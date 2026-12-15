/*
 * WaveDuck — Vencord plugin for the WaveDuck bridge (Wave Link ducking).
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Main process side. The renderer reaches it through
 * VencordNative.pluginHelpers.WaveDuck.<function>.
 *
 * The bridge (projects/wave-duck/bridge/bridge.js) listens on UDP
 * 127.0.0.1:9877 for trigger packets ({"key":n,"active":bool}) and control
 * packets ({"cmd":...}, answered with its state).
 */

import { type ChildProcess, spawn } from "child_process";
import { createSocket, type Socket } from "dgram";
import { app, globalShortcut, type IpcMainInvokeEvent } from "electron";
import { closeSync, existsSync, openSync } from "fs";
import { join } from "path";

const BRIDGE_PORT = 9877;
const BRIDGE_HOST = "127.0.0.1";
/** Must match DISCORD_KEY in store.ts. Outside the VST's keys (0-3). */
const DISCORD_TRIGGER_KEY = 100;

export interface BridgeStatus {
    enabled: boolean;
    connected: boolean;
    ducking: boolean;
    disabledKeys: number[];
    keys: number[];
    duckDb: number;
    releaseMs: number;
    fadeMs: number;
}

function parseStatus(text: string): BridgeStatus | null {
    try {
        const reply = JSON.parse(text);
        if (!reply?.waveDuck) return null;
        return {
            enabled: !!reply.enabled,
            connected: !!reply.connected,
            ducking: !!reply.ducking,
            disabledKeys: Array.isArray(reply.disabledKeys) ? reply.disabledKeys : [],
            keys: Array.isArray(reply.keys) ? reply.keys : [],
            duckDb: Number(reply.duckDb ?? -12),
            releaseMs: Number(reply.releaseMs ?? 800),
            fadeMs: Number(reply.fadeMs ?? 150)
        };
    } catch {
        return null;
    }
}

// ------------------------------------------------------------ live updates

/**
 * One socket subscribed to the bridge: it pushes its state the moment it
 * changes (toggled from the Stream Deck, ducking starts, ...). The renderer
 * waits for changes with waitStatus.
 */
const RENEW_MS = 2000;
let subSocket: Socket | null = null;
let subTimer: ReturnType<typeof setInterval> | null = null;
let latest: BridgeStatus | null = null;
let latestJson = "null";
let lastReplyAt = 0;
let statusWaiters: ((json: string) => void)[] = [];

function publish(status: BridgeStatus | null) {
    const json = JSON.stringify(status);
    latest = status;
    if (json === latestJson) return;
    latestJson = json;
    const waiters = statusWaiters;
    statusWaiters = [];
    for (const waiter of waiters) waiter(json);
}

function renew() {
    if (!subSocket) {
        const socket = createSocket("udp4");
        subSocket = socket;
        socket.on("message", message => {
            const status = parseStatus(message.toString());
            if (!status) return;
            lastReplyAt = Date.now();
            publish(status);
        });
        socket.on("error", () => {
            try {
                socket.close();
            } catch { }
            if (subSocket === socket) subSocket = null;
        });
        socket.bind(0, BRIDGE_HOST, () => renew());
        socket.unref();
        return;
    }
    // No answer to the last renewals: the bridge went away.
    if (latest && Date.now() - lastReplyAt > RENEW_MS + 1000) publish(null);
    subSocket.send(JSON.stringify({ cmd: "subscribe" }), BRIDGE_PORT, BRIDGE_HOST, () => { });
}

/**
 * Resolves with the bridge state (JSON) as soon as it differs from known,
 * or after 25 s with the current one (the renderer then asks again).
 */
export function waitStatus(_: IpcMainInvokeEvent, known: string): Promise<string> {
    if (!subTimer) {
        subTimer = setInterval(renew, RENEW_MS);
        renew();
    }
    if (known !== latestJson) return Promise.resolve(latestJson);
    return new Promise(resolve => {
        const waiter = (json: string) => { clearTimeout(timer); resolve(json); };
        const timer = setTimeout(() => {
            statusWaiters = statusWaiters.filter(w => w !== waiter);
            resolve(latestJson);
        }, 25000);
        statusWaiters.push(waiter);
    });
}

/** Ends the live updates (plugin disabled): no more renewals, waiters answered. */
export async function stopLive(_: IpcMainInvokeEvent): Promise<void> {
    if (subTimer) clearInterval(subTimer);
    subTimer = null;
    if (subSocket) {
        try {
            subSocket.close();
        } catch { }
        subSocket = null;
    }
    const waiters = statusWaiters;
    statusWaiters = [];
    for (const waiter of waiters) waiter(latestJson);
}

/** Sends one control packet and waits for the answer. Null = bridge not running. */
export function command(_: IpcMainInvokeEvent, packet: Record<string, unknown>): Promise<BridgeStatus | null> {
    return new Promise(resolve => {
        const socket = createSocket("udp4");
        let done = false;
        const finish = (value: BridgeStatus | null) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            try {
                socket.close();
            } catch { }
            resolve(value);
        };
        const timer = setTimeout(() => finish(null), 600);
        socket.on("error", () => finish(null));
        socket.on("message", message => {
            const status = parseStatus(message.toString());
            if (!status) return;
            // Keep the live state in step with answers to our own commands too.
            lastReplyAt = Date.now();
            publish(status);
            finish(status);
        });
        socket.send(JSON.stringify(packet), BRIDGE_PORT, BRIDGE_HOST, error => { if (error) finish(null); });
    });
}

// One long lived socket for the frequent trigger packets.
let triggerSocket: Socket | null = null;

/** Discord speaking trigger: fire and forget, no answer. */
export async function sendTrigger(_: IpcMainInvokeEvent, key: number, active: boolean): Promise<void> {
    if (!triggerSocket) {
        triggerSocket = createSocket("udp4");
        triggerSocket.on("error", () => {
            try {
                triggerSocket?.close();
            } catch { }
            triggerSocket = null;
        });
        triggerSocket.unref();
    }
    triggerSocket.send(JSON.stringify({ key, active }), BRIDGE_PORT, BRIDGE_HOST, () => { });
}

// ---------------------------------------------------------------- start bridge

let bridgeChild: ChildProcess | null = null;

function expand(path: string): string {
    return path.replace(/%([^%]+)%/g, (whole, name) => process.env[name] ?? whole);
}

/**
 * Starts bridge.js from the given folder (hidden, logs to bridge.log /
 * bridge.err.log next to it). Returns an error text, or "" on success.
 * The bridge keeps running when Discord closes.
 */
export async function startBridge(_: IpcMainInvokeEvent, folder: string): Promise<string> {
    const dir = expand(String(folder ?? "").trim());
    if (!dir) return "the bridge folder is not set (WaveDuck settings)";
    const script = join(dir, "bridge.js");
    if (!existsSync(script)) return `bridge.js was not found in ${dir}`;
    if (!existsSync(join(dir, "node_modules"))) return `the bridge's packages are not installed: run "npm install" in ${dir}`;
    if (await command(null as any, { cmd: "status" })) return "";

    let out: number | undefined;
    let err: number | undefined;
    // spawn reports a missing "node" asynchronously as an "error" event; without
    // a listener that would throw in Discord's main process.
    let spawnError = "";
    try {
        out = openSync(join(dir, "bridge.log"), "w");
        err = openSync(join(dir, "bridge.err.log"), "w");
        bridgeChild = spawn("node", ["bridge.js"], {
            cwd: dir,
            detached: true,
            windowsHide: true,
            stdio: ["ignore", out, err],
            shell: false
        });
        bridgeChild.on("error", error => {
            spawnError = error.message;
        });
        bridgeChild.unref();
    } catch (error) {
        return `the bridge could not be started: ${(error as Error).message} (is Node.js installed?)`;
    } finally {
        if (out !== undefined) closeSync(out);
        if (err !== undefined) closeSync(err);
    }

    // Wait until it answers (connecting to Wave Link takes a moment).
    for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 250));
        if (spawnError) return `the bridge could not be started: ${spawnError} (is Node.js installed and on PATH?)`;
        if (await command(null as any, { cmd: "status" })) return "";
    }
    return `the bridge did not answer after starting; see ${join(dir, "bridge.err.log")}`;
}

// ----------------------------------------------------------------- hotkey

let hotkeyAccelerator = "";
let hotkeyWaiter: ((pressed: boolean) => void) | null = null;
let hotkeyPresses = 0;

function answerWaiter(pressed: boolean) {
    const waiter = hotkeyWaiter;
    hotkeyWaiter = null;
    waiter?.(pressed);
}

/** Registers the system wide toggle shortcut ("" = none). Returns an error text or "". */
export async function setHotkey(_: IpcMainInvokeEvent, accelerator: string): Promise<string> {
    accelerator = String(accelerator ?? "").trim();
    if (hotkeyAccelerator) {
        try {
            globalShortcut.unregister(hotkeyAccelerator);
        } catch { }
        hotkeyAccelerator = "";
    }
    if (!accelerator) return "";
    try {
        const ok = globalShortcut.register(accelerator, () => {
            if (hotkeyWaiter) answerWaiter(true);
            else hotkeyPresses++;
        });
        if (!ok) return `"${accelerator}" is already used by another application`;
    } catch (error) {
        return `"${accelerator}" is not a valid shortcut (${(error as Error).message})`;
    }
    hotkeyAccelerator = accelerator;
    return "";
}

export function waitHotkey(_: IpcMainInvokeEvent): Promise<boolean> {
    if (hotkeyPresses > 0) {
        hotkeyPresses--;
        return Promise.resolve(true);
    }
    answerWaiter(false);
    return new Promise(resolve => { hotkeyWaiter = resolve; });
}

export async function cancelHotkeyWait(_: IpcMainInvokeEvent): Promise<void> {
    hotkeyPresses = 0;
    answerWaiter(false);
}

app.on("will-quit", () => {
    if (hotkeyAccelerator) {
        try {
            globalShortcut.unregister(hotkeyAccelerator);
        } catch { }
    }
    // Make sure nothing stays ducked because of Discord.
    try {
        triggerSocket?.send(JSON.stringify({ key: DISCORD_TRIGGER_KEY, active: false }), BRIDGE_PORT, BRIDGE_HOST);
    } catch { }
});
