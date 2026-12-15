/*
 * WaveDuck — renderer state: the bridge's state (polled), who is speaking in
 * the voice channel, and the Discord speaking trigger sent to the bridge.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { PluginNative } from "@utils/types";
import { MediaEngineStore, React, SelectedChannelStore, showToast, UserStore } from "@webpack/common";

import { settings } from "./settings";

type NativeApi = PluginNative<typeof import("./native")>;
const Native = (VencordNative.pluginHelpers.WaveDuck ?? null) as NativeApi | null;

export type BridgeStatus = Awaited<ReturnType<NativeApi["command"]>>;

/**
 * Trigger keys in the bridge's config.json. The VST sends 0-3 (its Trigger
 * Key 1-4); Discord uses 100 so the two never mix.
 */
export const DISCORD_KEY = 100;

const POLL_MS = 10000;
/** The bridge treats a key as released after 500 ms without packets. */
const HEARTBEAT_MS = 150;

export interface WaveDuckState {
    /** null = bridge not running (or not asked yet). */
    bridge: BridgeStatus;
    checked: boolean;
    pending: boolean;
    /** Users that currently trigger the duck (already filtered by the settings). */
    triggering: string[];
    startError: string;
    hotkeyError: string;
}

let state: WaveDuckState = { bridge: null, checked: false, pending: false, triggering: [], startError: "", hotkeyError: "" };
const listeners = new Set<() => void>();

function set(patch: Partial<WaveDuckState>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
}

export function useWaveDuck(): WaveDuckState {
    return React.useSyncExternalStore(
        listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        () => state
    );
}

export const getState = () => state;

function sameBridge(a: BridgeStatus, b: BridgeStatus) {
    return JSON.stringify(a) === JSON.stringify(b);
}

// ------------------------------------------------------------------ bridge

async function send(packet: Record<string, unknown>): Promise<BridgeStatus> {
    if (!Native) return null;
    const result = await Native.command(packet).catch(() => null);
    if (!sameBridge(result, state.bridge) || !state.checked) set({ bridge: result, checked: true });
    return result;
}

export const refresh = () => send({ cmd: "status" });

/** Pushes the trigger choices from the settings to the bridge. */
export async function syncTriggers(): Promise<void> {
    const keys = state.bridge?.keys?.length ? state.bridge.keys : [0, DISCORD_KEY];
    // Every key that is not Discord's is a VST key: the VST switch covers all of them.
    for (const key of new Set([...keys, 0, 1, 2, 3, DISCORD_KEY])) {
        await send({ cmd: "setKeyEnabled", key, enabled: key === DISCORD_KEY ? settings.store.discordTrigger : settings.store.vstTrigger });
    }
}

export async function setEnabled(enabled: boolean): Promise<void> {
    if (!state.bridge || state.pending) return;
    set({ bridge: { ...state.bridge, enabled }, pending: true });
    try {
        const result = await send({ cmd: "setEnabled", enabled });
        if (!result) toast("WaveDuck bridge is not running", "critical");
        else toast(result.enabled ? "WaveDuck: ducking on" : "WaveDuck: ducking off", result.enabled ? "success" : "default");
    } finally {
        set({ pending: false });
    }
}

export const toggle = () => state.bridge ? setEnabled(!state.bridge.enabled) : startBridge(true);

export const setTuning = (tuning: { duckDb?: number; releaseMs?: number; fadeMs?: number; }) => send({ cmd: "setTuning", ...tuning });

export const testDuck = () => send({ cmd: "test", ms: 2500 });

export async function startBridge(manual = false): Promise<void> {
    if (!Native) return;
    set({ startError: "" });
    const error = await Native.startBridge(settings.store.bridgeFolder);
    set({ startError: error });
    await refresh();
    if (state.bridge) await syncTriggers();
    if (manual) toast(error ? `WaveDuck: ${error}` : "WaveDuck bridge started", error ? "critical" : "success");
}

function toast(text: string, variant: "success" | "critical" | "default") {
    if (settings.store.showToasts) showToast({ text, variant });
}

// ------------------------------------------------------- Discord speaking

/** userId -> speaking flags, for the voice channel you are in (context "default"). */
const speaking = new Map<string, number>();

function ignoredUsers(): Set<string> {
    return new Set((settings.store.ignoredUsers ?? "").split(/[\s,;]+/).map(s => s.trim()).filter(Boolean));
}

/** The speakers that should duck right now, after every setting is applied. */
function triggeringUsers(): string[] {
    if (!settings.store.discordTrigger || !SelectedChannelStore.getVoiceChannelId()) return [];
    const engine = MediaEngineStore as any;
    if (settings.store.ignoreWhenDeafened && engine?.isSelfDeaf?.()) return [];
    const me = UserStore.getCurrentUser()?.id;
    const ignored = ignoredUsers();
    const result: string[] = [];
    for (const [userId, flags] of speaking) {
        if (!flags) continue;
        if (userId === me && !settings.store.duckOwnVoice) continue;
        if (ignored.has(userId)) continue;
        if (settings.store.ignoreBots && UserStore.getUser(userId)?.bot) continue;
        if (settings.store.ignoreLocallyMuted && userId !== me
            && (engine?.isLocalMute?.(userId) || engine?.getLocalVolume?.(userId) === 0)) continue;
        result.push(userId);
    }
    return result;
}

export function onSpeaking(userId: string, flags: number, context?: string) {
    if (context && context !== "default") return;
    if (flags) speaking.set(userId, flags);
    else speaking.delete(userId);
    tick();
}

export function onVoiceChannelChanged() {
    speaking.clear();
    tick();
}

let lastActive = false;

/** Sends the Discord trigger (heartbeat while active, one "off" when it ends). */
function tick() {
    const users = triggeringUsers();
    const active = users.length > 0;
    if (users.join() !== state.triggering.join()) set({ triggering: users });
    if (!Native) return;
    if (active) void Native.sendTrigger(DISCORD_KEY, true);
    else if (lastActive) void Native.sendTrigger(DISCORD_KEY, false);
    lastActive = active;
}

// ----------------------------------------------------------------- hotkey

let hotkeyGeneration = 0;

export async function setHotkey(accelerator: string): Promise<void> {
    if (!Native) return;
    const generation = ++hotkeyGeneration;
    const error = await Native.setHotkey(accelerator ?? "");
    if (generation !== hotkeyGeneration) return;
    set({ hotkeyError: error });
    if (!accelerator?.trim() || error) {
        await Native.cancelHotkeyWait();
        return;
    }
    while (generation === hotkeyGeneration) {
        const pressed = await Native.waitHotkey().catch(() => null);
        if (pressed === null || generation !== hotkeyGeneration) return;
        if (pressed) await toggle();
    }
}

// --------------------------------------------------------------- lifecycle

let pollTimer: ReturnType<typeof setInterval> | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

/** Follows the bridge's pushed state while the plugin runs (instant sync). */
let liveGeneration = 0;
async function followLive(generation: number) {
    if (!Native) return;
    let known = JSON.stringify(state.bridge);
    while (generation === liveGeneration) {
        const json = await Native.waitStatus(known).catch(() => null);
        if (json === null || generation !== liveGeneration) return;
        known = json;
        if (state.pending) continue;
        const bridge = JSON.parse(json) as BridgeStatus;
        if (!sameBridge(bridge, state.bridge) || !state.checked) set({ bridge, checked: true });
    }
}

export async function start(): Promise<void> {
    // The live updates do the work; this slow poll is only a safety net.
    pollTimer = setInterval(() => void refresh(), POLL_MS);
    void followLive(++liveGeneration);
    heartbeatTimer = setInterval(tick, HEARTBEAT_MS);
    await refresh();
    if (!state.bridge && settings.store.autoStartBridge) await startBridge();
    else if (state.bridge) await syncTriggers();
    void setHotkey(settings.store.toggleHotkey ?? "");
}

export async function stop(): Promise<void> {
    if (pollTimer) clearInterval(pollTimer);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    pollTimer = heartbeatTimer = null;
    liveGeneration++;
    if (Native) await Native.stopLive().catch(() => { });
    speaking.clear();
    if (lastActive && Native) await Native.sendTrigger(DISCORD_KEY, false);
    lastActive = false;
    hotkeyGeneration++;
    if (Native) {
        await Native.setHotkey("");
        await Native.cancelHotkeyWait();
    }
}
