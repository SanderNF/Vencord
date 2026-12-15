/*
 * WaveDuck — the account panel button and the settings panel.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { plugins } from "@api/PluginManager";
import ErrorBoundary from "@components/ErrorBoundary";
import { openPluginModal } from "@components/settings";
import { Button } from "@components/Button";
import { classes } from "@utils/misc";
import { findComponentByCodeLazy } from "@webpack";
import { UserStore, useState } from "@webpack/common";

import { settings } from "./settings";
import { refresh, setEnabled, setTuning, startBridge, testDuck, toggle, useWaveDuck } from "./store";

const cl = (name: string) => `vc-waveduck-${name}`;

type PanelButtonComponent = React.ComponentType<{
    onClick?: () => void;
    onContextMenu?: (event: React.MouseEvent) => void;
    tooltipText?: string | null;
    iconForeground?: string;
    redGlow?: boolean;
    icon?: (props: { width?: number; colorClass?: string; }) => React.ReactNode;
    role?: string;
    plated?: boolean;
}>;

// Discord's own account panel button (the row with mute/deafen).
const PanelButton = findComponentByCodeLazy(".GREEN,positionKeyStemOverride:") as PanelButtonComponent;

type IconKind = "on" | "ducking" | "off" | "offline";

/** Speaker with a downward arrow (ducking); slashed when off. */
export function DuckIcon({ kind, size = 20, className }: { kind: IconKind; size?: number; className?: string; }) {
    return (
        <svg className={classes(cl("icon"), className)} data-kind={kind} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
            <path fill="currentColor" d="M3 9.5v5c0 .55.45 1 1 1h3l4.3 3.6c.65.54 1.7.08 1.7-.77V5.67c0-.85-1.05-1.31-1.7-.77L7 8.5H4c-.55 0-1 .45-1 1z" />
            {kind === "off" || kind === "offline"
                ? <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M3 3l18 18" />
                : <path
                    className={cl("arrow")}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M18 6v10m-3.5-3.5L18 16l3.5-3.5"
                />}
        </svg>
    );
}

function kindOf(state: ReturnType<typeof useWaveDuck>): IconKind {
    if (!state.bridge) return "offline";
    if (!state.bridge.enabled) return "off";
    return state.bridge.ducking ? "ducking" : "on";
}

function describe(state: ReturnType<typeof useWaveDuck>): string {
    const { bridge } = state;
    if (!bridge) return state.checked ? "bridge not running (click to start it)" : "checking…";
    if (!bridge.connected) return "waiting for Wave Link";
    if (!bridge.enabled) return "off";
    return bridge.ducking ? "on, ducking now" : "on";
}

export const AccountPanelButton = ErrorBoundary.wrap(function AccountPanelButton(props: { nameplate?: unknown; iconForeground?: string; }) {
    const { showButton } = settings.use(["showButton"]);
    const state = useWaveDuck();
    if (!showButton) return null;
    const kind = kindOf(state);
    return (
        <PanelButton
            onClick={() => void toggle()}
            // Right click: the WaveDuck settings (status, duck amount, test, ...).
            onContextMenu={event => {
                event.preventDefault();
                const plugin = plugins.WaveDuck;
                if (plugin) openPluginModal(plugin);
            }}
            tooltipText={`WaveDuck: ${describe(state)} · right click for settings`}
            iconForeground={props?.iconForeground}
            icon={(p: { width?: number; colorClass?: string; }) => <DuckIcon kind={kind} size={p?.width ?? 20} className={p?.colorClass} />}
            redGlow={kind === "off"}
            role="button"
            plated={props?.nameplate != null}
        />
    );
}, { noop: true });

// ------------------------------------------------------------ settings panel

function Slider({ label, value, min, max, step, unit, onCommit }: {
    label: string; value: number; min: number; max: number; step: number; unit: string;
    onCommit(value: number): void;
}) {
    const [draft, setDraft] = useState<number | null>(null);
    const shown = draft ?? value;
    const commit = () => {
        if (draft !== null && draft !== value) onCommit(draft);
        setDraft(null);
    };
    return (
        <label className={cl("slider")}>
            <span className={cl("slider-label")}>{label}</span>
            <input
                type="range"
                min={min}
                max={max}
                step={step}
                value={shown}
                onChange={e => setDraft(Number(e.currentTarget.value))}
                onPointerUp={commit}
                onKeyUp={commit}
                onBlur={commit}
            />
            <span className={cl("slider-value")}>{shown}{unit}</span>
        </label>
    );
}

export function SettingsPanel() {
    const state = useWaveDuck();
    const { bridge } = state;
    const kind = kindOf(state);
    const names = state.triggering.map(id => UserStore.getUser(id)?.globalName || UserStore.getUser(id)?.username || id);

    return (
        <div className={cl("panel")}>
            <div className={cl("status")} data-kind={kind}>
                <DuckIcon kind={kind} size={28} />
                <div className={cl("status-text")}>
                    <div className={cl("status-title")}>WaveDuck is {describe(state)}</div>
                    <div className={cl("status-detail")}>
                        {bridge
                            ? names.length ? `Ducking for: ${names.join(", ")}` : "Nobody in your voice channel is triggering it right now."
                            : state.startError || "The bridge lowers your Wave Link channels while people talk."}
                    </div>
                </div>
                {bridge
                    ? <Button size="small" variant={bridge.enabled ? "secondary" : "primary"} disabled={state.pending} onClick={() => void setEnabled(!bridge.enabled)}>
                        {bridge.enabled ? "Turn off" : "Turn on"}
                    </Button>
                    : <Button size="small" onClick={() => void startBridge(true)}>Start bridge</Button>}
            </div>

            {bridge && (
                <>
                    <Slider label="Duck amount" value={bridge.duckDb} min={Math.min(-40, Math.floor(bridge.duckDb))} max={0} step={0.5} unit=" dB" onCommit={duckDb => void setTuning({ duckDb })} />
                    <Slider label="Release after talking stops" value={bridge.releaseMs} min={0} max={3000} step={50} unit=" ms" onCommit={releaseMs => void setTuning({ releaseMs })} />
                    <Slider label="Fade speed" value={bridge.fadeMs} min={20} max={1000} step={10} unit=" ms" onCommit={fadeMs => void setTuning({ fadeMs })} />
                    <div className={cl("actions")}>
                        <Button size="small" variant="secondary" disabled={!bridge.enabled} onClick={() => void testDuck()}>Test duck (2.5 s)</Button>
                        <Button size="small" variant="secondary" onClick={() => void refresh()}>Refresh</Button>
                    </div>
                    <div className={cl("hint")}>
                        Triggers: Discord speaking {settings.store.discordTrigger ? "on" : "off"} · VST {settings.store.vstTrigger ? "on" : "off"}
                        {bridge.connected ? "" : " · Wave Link is not connected to the bridge"}
                    </div>
                </>
            )}
            {state.hotkeyError && <div className={cl("error")}>Shortcut: {state.hotkeyError}</div>}
        </div>
    );
}
