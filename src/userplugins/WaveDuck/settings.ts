/*
 * WaveDuck — plugin settings.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

/** Set by index.tsx (avoids an import cycle between settings and store). */
export const hooks = {
    triggers: () => { },
    hotkey: (_: string) => { }
};

export const settings = definePluginSettings({
    showButton: {
        type: OptionType.BOOLEAN,
        description: "Show the WaveDuck button next to the microphone and headphone buttons (click: ducking on/off)",
        default: true
    },
    discordTrigger: {
        type: OptionType.BOOLEAN,
        description: "Duck when people speak in your Discord voice channel (uses Discord's own speaking indicator)",
        default: true,
        onChange: () => hooks.triggers()
    },
    vstTrigger: {
        type: OptionType.BOOLEAN,
        description: "Also duck from the WaveDuck Trigger VST in Wave Link (the original trigger). Turn off to use only Discord's speaking indicator.",
        default: true,
        onChange: () => hooks.triggers()
    },
    duckOwnVoice: {
        type: OptionType.BOOLEAN,
        description: "Also duck while you speak yourself",
        default: false
    },
    ignoreBots: {
        type: OptionType.BOOLEAN,
        description: "Don't duck for bots (music bots, soundboard bots)",
        default: true
    },
    ignoreLocallyMuted: {
        type: OptionType.BOOLEAN,
        description: "Don't duck for people you muted or turned down to 0 %",
        default: true
    },
    ignoreWhenDeafened: {
        type: OptionType.BOOLEAN,
        description: "Don't duck while you are deafened",
        default: true
    },
    ignoredUsers: {
        type: OptionType.STRING,
        description: "Never duck for these users: user IDs separated by commas (right click a user → Copy User ID, needs Developer Mode)",
        default: "",
        placeholder: "123456789012345678, 234567890123456789"
    },
    toggleHotkey: {
        type: OptionType.STRING,
        description: "Shortcut to turn ducking on/off, works everywhere (also in games). Examples: Ctrl+Alt+D, Ctrl+Shift+F10. Empty = off.",
        default: "",
        placeholder: "Ctrl+Alt+D",
        onChange: (value: string) => hooks.hotkey(value)
    },
    showToasts: {
        type: OptionType.BOOLEAN,
        description: "Show a short message when ducking is turned on or off",
        default: true
    },
    autoStartBridge: {
        type: OptionType.BOOLEAN,
        description: "Start the WaveDuck bridge with Discord if it is not running",
        default: true
    },
    bridgeFolder: {
        type: OptionType.STRING,
        description: "Folder that contains bridge.js (%VARIABLES% allowed), needed to start the bridge",
        default: "",
        placeholder: "C:\\path\\to\\wave-duck\\bridge"
    }
});
