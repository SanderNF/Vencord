/*
 * WaveDuck — Vencord plugin for the WaveDuck bridge.
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The bridge (projects/wave-duck/bridge) lowers Wave Link channels while
 * people talk. This plugin:
 *   - tells the bridge when someone in your voice channel speaks, straight
 *     from Discord's speaking indicator (trigger key 100; the VST uses 0-3),
 *     with filters (yourself, bots, muted people, an ignore list, deafened);
 *   - adds an optional on/off button next to mute/deafen, a toggle shortcut,
 *     and a settings panel (status, duck amount, release, fade, test);
 *   - starts the bridge with Discord if it is not running.
 */

import definePlugin from "@utils/types";

import { hooks, settings } from "./settings";
import { onSpeaking, onVoiceChannelChanged, setHotkey, start, stop, syncTriggers } from "./store";
import managedStyle from "./style.css?managed";
import { AccountPanelButton, SettingsPanel } from "./ui";

export default definePlugin({
    name: "WaveDuck",
    description: "Lowers your Wave Link channels while people talk in Discord (WaveDuck bridge), with an optional on/off button.",
    tags: ["Voice", "Media"],
    authors: [{ name: "Nova", id: 0n }],
    enabledByDefault: true,
    settings,
    managedStyle,
    settingsAboutComponent: SettingsPanel,

    patches: [
        {
            // The row with Discord's own mute/deafen buttons. Anchored on the
            // account section itself (like StreamAudioFilter), so both plugins
            // and GameActivityToggle can add buttons there.
            find: "#{intl::USER_PROFILE_ACCOUNT_POPOUT_BUTTON_A11Y_LABEL}",
            replacement: {
                match: /(?=\(0,\i\.jsxs?\)\(\i,\{accountContainerRef:[^}]{0,300}?iconForeground:([^,]{1,60}),)/,
                replace: "$self.AccountPanelButton({...arguments[0],iconForeground:$1}),"
            }
        }
    ],

    flux: {
        SPEAKING({ userId, speakingFlags, context }: { userId: string; speakingFlags: number; context?: string; }) {
            onSpeaking(userId, speakingFlags, context);
        },
        VOICE_CHANNEL_SELECT() {
            onVoiceChannelChanged();
        }
    },

    AccountPanelButton,

    async start() {
        hooks.triggers = () => void syncTriggers();
        hooks.hotkey = value => void setHotkey(value);
        await start();
    },

    async stop() {
        hooks.triggers = () => { };
        hooks.hotkey = () => { };
        await stop();
    }
});
