/*
 * TimestampHelper: Vencord userplugin
 *
 * 1. Auto-detects times/dates while you type ("3pm", "14:30", "tomorrow 9am",
 *    "2026-12-16 14:00", "16.12.2026 kl 14") and shows a bar above the chat box
 *    where each match can be turned into a Discord timestamp <t:UNIX:style>.
 * 2. Adds a clock button to the chat bar that opens an insert panel: pick a
 *    date and time, choose a style (each style shows a live preview), insert.
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { definePluginSettings } from "@api/Settings";
import { insertTextIntoChatInputBox } from "@utils/discord";
import definePlugin, { IconComponent, OptionType } from "@utils/types";

// ---------------------------------------------------------------------------
// Discord timestamp styles
// ---------------------------------------------------------------------------

const STYLES = [
    { code: "t", label: "Short time" },
    { code: "T", label: "Long time" },
    { code: "d", label: "Short date" },
    { code: "D", label: "Long date" },
    { code: "f", label: "Short date & time" },
    { code: "F", label: "Full date & time" },
    { code: "R", label: "Relative" },
] as const;

type StyleCode = typeof STYLES[number]["code"];

function locale() {
    return navigator.language || undefined;
}

function relative(date: Date): string {
    const diffSec = Math.round((date.getTime() - Date.now()) / 1000);
    const abs = Math.abs(diffSec);
    const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: "auto" });

    if (abs < 60) return rtf.format(Math.round(diffSec), "second");
    if (abs < 3600) return rtf.format(Math.round(diffSec / 60), "minute");
    if (abs < 86400) return rtf.format(Math.round(diffSec / 3600), "hour");
    if (abs < 86400 * 30) return rtf.format(Math.round(diffSec / 86400), "day");
    if (abs < 86400 * 365) return rtf.format(Math.round(diffSec / (86400 * 30)), "month");
    return rtf.format(Math.round(diffSec / (86400 * 365)), "year");
}

/** Human preview of how Discord will roughly render a style for this date. */
function preview(date: Date, code: StyleCode): string {
    const loc = locale();
    const time = (opts: Intl.DateTimeFormatOptions) => date.toLocaleTimeString(loc, opts);
    const day = (opts: Intl.DateTimeFormatOptions) => date.toLocaleDateString(loc, opts);

    switch (code) {
        case "t": return time({ hour: "2-digit", minute: "2-digit" });
        case "T": return time({ hour: "2-digit", minute: "2-digit", second: "2-digit" });
        case "d": return day({ year: "numeric", month: "2-digit", day: "2-digit" });
        case "D": return day({ year: "numeric", month: "long", day: "numeric" });
        case "f": return `${preview(date, "D")} ${preview(date, "t")}`;
        case "F": return `${day({ weekday: "long", year: "numeric", month: "long", day: "numeric" })} ${preview(date, "t")}`;
        case "R": return relative(date);
    }
}

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

interface Found {
    start: number;
    end: number;
    text: string;
    date: Date;
}

// Groups: 1 = date token, 2-4 = 12h time (hour, minute, am/pm), 5-6 = 24h time
const DETECT_SRC =
    String.raw`(?:\b(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\.\d{1,2}\.\d{4}|today|tomorrow|tmr|i dag|i morgen)\s+(?:at\s+|kl\.?\s*)?)?` +
    String.raw`\b(?:(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b|([01]?\d|2[0-3]):([0-5]\d)\b)`;

function parseMatch(m: RegExpExecArray): Date | null {
    const [, dateTok, h12, min12, ampm, h24, min24] = m;

    let hour: number;
    let minute: number;
    if (ampm) {
        const h = Number(h12);
        if (h < 1 || h > 12) return null;
        hour = (h % 12) + (ampm.toLowerCase() === "pm" ? 12 : 0);
        minute = Number(min12 ?? 0);
    } else {
        hour = Number(h24);
        minute = Number(min24);
    }

    const now = new Date();
    let y = now.getFullYear();
    let mo = now.getMonth();
    let d = now.getDate();

    if (dateTok) {
        const t = dateTok.toLowerCase();
        if (t === "tomorrow" || t === "tmr" || t === "i morgen") {
            d += 1;
        } else if (t === "today" || t === "i dag") {
            // keep today
        } else if (t.includes("-")) {
            const [a, b, c] = t.split("-").map(Number);
            y = a; mo = b - 1; d = c;
        } else {
            const [a, b, c] = t.split(".").map(Number);
            d = a; mo = b - 1; y = c;
        }
    }

    const date = new Date(y, mo, d, hour, minute, 0, 0);
    return isNaN(date.getTime()) ? null : date;
}

export function detect(text: string): Found[] {
    // Hide existing <t:...> timestamps so their digits are not matched again.
    const masked = text.replace(/<t:[^>]*>/g, s => " ".repeat(s.length));
    const re = new RegExp(DETECT_SRC, "gi");
    const out: Found[] = [];

    let m: RegExpExecArray | null;
    while ((m = re.exec(masked))) {
        const date = parseMatch(m);
        if (!date) continue;
        const start = m.index;
        const end = start + m[0].length;
        out.push({ start, end, text: text.slice(start, end), date });
    }
    return out;
}

// ---------------------------------------------------------------------------
// Editor helpers (Discord's chat box is a Slate contenteditable)
// ---------------------------------------------------------------------------

function currentEditor(): HTMLElement | null {
    return (
        document.querySelector<HTMLElement>('[class*="channelTextArea"] [role="textbox"]') ??
        document.querySelector<HTMLElement>('[role="textbox"][contenteditable="true"]')
    );
}

function anchorOf(editor: HTMLElement): HTMLElement {
    return (editor.closest('[class*="channelTextArea"]') as HTMLElement | null) ?? editor;
}

function textNodes(root: HTMLElement): Text[] {
    const out: Text[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n: Node | null;
    while ((n = walker.nextNode())) out.push(n as Text);
    return out;
}

function editorText(root: HTMLElement): string {
    return textNodes(root).map(n => n.data).join("");
}

/** Replace [start, end) of the editor's plain text with `replacement`. */
function replaceRange(root: HTMLElement, start: number, end: number, replacement: string): boolean {
    let pos = 0;
    let s: [Text, number] | null = null;
    let e: [Text, number] | null = null;

    for (const node of textNodes(root)) {
        const len = node.data.length;
        if (!s && start < pos + len) s = [node, start - pos];
        if (!e && end <= pos + len) {
            e = [node, end - pos];
            break;
        }
        pos += len;
    }
    if (!s || !e) return false;

    root.focus();
    const range = document.createRange();
    range.setStart(s[0], s[1]);
    range.setEnd(e[0], e[1]);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);

    return document.execCommand("insertText", false, replacement);
}

// ---------------------------------------------------------------------------
// Tiny DOM helper
// ---------------------------------------------------------------------------

type Child = Node | string | false | null | undefined;

function h<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    props: Record<string, any> = {},
    ...children: Child[]
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === "style" && typeof v === "object") Object.assign(node.style, v);
        else if (k === "class") node.className = v;
        else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
        else node.setAttribute(k, v === true ? "" : String(v));
    }
    for (const c of children) if (c != null && c !== false) node.append(c);
    return node;
}

const FLOATING = {
    position: "fixed",
    zIndex: "10000",
    background: "var(--background-floating)",
    color: "var(--text-normal)",
    border: "1px solid var(--background-modifier-accent)",
    borderRadius: "8px",
    boxShadow: "0 8px 24px rgba(0,0,0,0.35)",
    padding: "8px",
    fontFamily: "var(--font-primary)",
    fontSize: "13px",
} as const;

const BTN = {
    background: "var(--background-secondary)",
    color: "var(--text-normal)",
    border: "1px solid var(--background-modifier-accent)",
    borderRadius: "5px",
    padding: "4px 8px",
    cursor: "pointer",
    fontSize: "12px",
    whiteSpace: "nowrap",
} as const;

// ---------------------------------------------------------------------------
// Auto-detect suggestion bar
// ---------------------------------------------------------------------------

let bar: HTMLElement | null = null;
let refreshTimer: number | undefined;

function hideBar() {
    if (bar) bar.style.display = "none";
}

function convert(editor: HTMLElement, f: Found, code: StyleCode) {
    const unix = Math.floor(f.date.getTime() / 1000);
    replaceRange(editor, f.start, f.end, `<t:${unix}:${code}>`);
    scheduleRefresh();
}

function suggestionRow(editor: HTMLElement, f: Found) {
    return h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: "4px", flexWrap: "wrap", padding: "2px 0" } },
        h("span", { style: { opacity: "0.75", marginRight: "4px" }, title: f.text }, `"${f.text}" →`),
        ...STYLES.map(s =>
            h(
                "button",
                {
                    style: BTN,
                    title: s.label,
                    onClick: (e: Event) => {
                        e.preventDefault();
                        e.stopPropagation();
                        convert(editor, f, s.code);
                    },
                },
                preview(f.date, s.code),
            ),
        ),
    );
}

function ensureBar(): HTMLElement {
    if (!bar) {
        bar = h("div", {
            id: "vc-ts-bar",
            style: { ...FLOATING, display: "none", flexDirection: "column", gap: "2px", maxHeight: "40vh", overflowY: "auto" },
            // Keep focus in the chat box while clicking the bar.
            onMouseDown: (e: Event) => e.preventDefault(),
        });
        document.body.append(bar);
    }
    return bar;
}

function refresh() {
    const editor = currentEditor();
    if (!settings.store.autoDetect || !editor) return hideBar();

    const found = detect(editorText(editor)).slice(0, 3);
    if (!found.length) return hideBar();

    const el = ensureBar();
    const rect = anchorOf(editor).getBoundingClientRect();
    el.replaceChildren(
        h(
            "div",
            { style: { display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "11px", opacity: "0.6" } },
            h("span", {}, "Timestamp detected"),
            h("button", { style: { ...BTN, padding: "0 6px" }, title: "Hide", onClick: hideBar }, "×"),
        ),
        ...found.map(f => suggestionRow(editor, f)),
    );
    Object.assign(el.style, {
        display: "flex",
        left: `${rect.left}px`,
        width: `${rect.width}px`,
        bottom: `${window.innerHeight - rect.top + 8}px`,
    });
}

function scheduleRefresh() {
    window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(refresh, 150);
}

function onInput() {
    scheduleRefresh();
}

// ---------------------------------------------------------------------------
// Insert panel (opened from the chat bar button)
// ---------------------------------------------------------------------------

let panel: HTMLElement | null = null;

function closePanel() {
    panel?.remove();
    panel = null;
    document.removeEventListener("mousedown", onDocDown, true);
    document.removeEventListener("keydown", onKey, true);
}

function onDocDown(e: MouseEvent) {
    const t = e.target as HTMLElement;
    if (panel?.contains(t)) return;
    if (t.closest("[data-vc-ts-btn]")) return; // the button itself toggles
    closePanel();
}

function onKey(e: KeyboardEvent) {
    if (e.key === "Escape") closePanel();
}

function toDateInput(d: Date) {
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function toTimeInput(d: Date) {
    const p = (n: number) => String(n).padStart(2, "0");
    return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

function openPanel() {
    closePanel();
    hideBar();

    const editor = currentEditor();
    const now = new Date();
    now.setSeconds(0, 0);

    let style: StyleCode = (settings.store.defaultStyle as StyleCode) || "f";

    const dateIn = h("input", { type: "date", value: toDateInput(now), style: { ...BTN, flex: "1" } }) as HTMLInputElement;
    const timeIn = h("input", { type: "time", value: toTimeInput(now), style: { ...BTN, flex: "1" } }) as HTMLInputElement;
    const list = h("div", { style: { display: "flex", flexDirection: "column", gap: "4px", marginTop: "6px" } });

    const readDate = (): Date | null => {
        if (!dateIn.value || !timeIn.value) return null;
        const [y, mo, d] = dateIn.value.split("-").map(Number);
        const [hh, mm] = timeIn.value.split(":").map(Number);
        const date = new Date(y, mo - 1, d, hh, mm, 0, 0);
        return isNaN(date.getTime()) ? null : date;
    };

    const renderList = () => {
        const d = readDate();
        list.replaceChildren(
            ...STYLES.map(s =>
                h(
                    "button",
                    {
                        style: {
                            ...BTN,
                            display: "flex",
                            alignItems: "center",
                            gap: "8px",
                            textAlign: "left",
                            background: s.code === style ? "var(--brand-500)" : BTN.background,
                            color: s.code === style ? "white" : BTN.color,
                        },
                        onClick: () => {
                            style = s.code;
                            renderList();
                        },
                    },
                    h("code", { style: { minWidth: "18px", opacity: "0.8" } }, s.code),
                    h("span", { style: { flex: "1" } }, s.label),
                    h("span", { style: { opacity: "0.9" } }, d ? preview(d, s.code) : "–"),
                ),
            ),
        );
    };

    dateIn.addEventListener("input", renderList);
    timeIn.addEventListener("input", renderList);

    const insertBtn = h(
        "button",
        {
            style: { ...BTN, background: "var(--brand-500)", color: "white", flex: "1" },
            onClick: () => {
                const d = readDate();
                if (!d) return;
                insertTextIntoChatInputBox(`<t:${Math.floor(d.getTime() / 1000)}:${style}>`);
                closePanel();
            },
        },
        "Insert",
    );

    const nowBtn = h(
        "button",
        {
            style: BTN,
            onClick: () => {
                const n = new Date();
                n.setSeconds(0, 0);
                dateIn.value = toDateInput(n);
                timeIn.value = toTimeInput(n);
                renderList();
            },
        },
        "Now",
    );

    const el = h(
        "div",
        {
            id: "vc-ts-panel",
            style: { ...FLOATING, width: "360px", display: "flex", flexDirection: "column", gap: "6px" },
        },
        h("div", { style: { fontWeight: "600" } }, "Insert timestamp"),
        h("div", { style: { display: "flex", gap: "6px" } }, dateIn, timeIn, nowBtn),
        list,
        h("div", { style: { display: "flex", gap: "6px", marginTop: "4px" } }, insertBtn,
            h("button", { style: { ...BTN, flex: "1" }, onClick: closePanel }, "Cancel")),
    );

    const rect = (editor ? anchorOf(editor) : document.body).getBoundingClientRect();
    el.style.left = `${Math.max(8, rect.left)}px`;
    el.style.bottom = `${window.innerHeight - rect.top + 8}px`;

    document.body.append(el);
    panel = el;
    renderList();

    // Defer so the click that opened the panel doesn't immediately close it.
    setTimeout(() => {
        document.addEventListener("mousedown", onDocDown, true);
        document.addEventListener("keydown", onKey, true);
    }, 0);
}

// ---------------------------------------------------------------------------
// Chat bar button + icon
// ---------------------------------------------------------------------------

const ClockIcon: IconComponent = props => (
    <svg
        width={props.width ?? 20}
        height={props.height ?? 20}
        className={props.className}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
    >
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
    </svg>
);

const TimestampButton: ChatBarButtonFactory = ({ isMainChat }) => {
    if (!isMainChat) return null;

    return (
        <ChatBarButton
            tooltip="Insert timestamp"
            onClick={() => openPanel()}
            buttonProps={{ "data-vc-ts-btn": "" } as any}
        >
            <ClockIcon />
        </ChatBarButton>
    );
};

// ---------------------------------------------------------------------------
// Settings + plugin
// ---------------------------------------------------------------------------

const settings = definePluginSettings({
    autoDetect: {
        type: OptionType.BOOLEAN,
        description: "Detect times while typing and offer to convert them",
        default: true,
    },
    defaultStyle: {
        type: OptionType.SELECT,
        description: "Style preselected in the insert panel",
        default: "f",
        options: STYLES.map(s => ({ label: `${s.code}: ${s.label}`, value: s.code, default: s.code === "f" })),
    },
});

export default definePlugin({
    name: "TimestampHelper",
    description: "Detects times while you type, converts them to Discord timestamps, and adds a timestamp insert panel to the chat bar.",
    authors: [{ name: "Your name", id: 0n }],
    settings,

    start() {
        document.addEventListener("input", onInput, true);
        document.addEventListener("keyup", onInput, true);
    },

    stop() {
        document.removeEventListener("input", onInput, true);
        document.removeEventListener("keyup", onInput, true);
        window.clearTimeout(refreshTimer);
        closePanel();
        bar?.remove();
        bar = null;
    },

    chatBarButton: {
        icon: ClockIcon,
        render: TimestampButton,
    },
});
