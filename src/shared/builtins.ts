/**
 * Built-in plugins: shipped with ZERO, reviewed code, off by default. Each one runs only while enabled, so a
 * disabled plugin costs nothing. None of them reads, stores or sends account credentials.
 */

export type SettingValue = string | boolean | string[];

export type SettingDef =
  | { key: string; label: string; type: 'bool'; default: boolean }
  | { key: string; label: string; type: 'text'; default: string; max: number; placeholder?: string; /** kept and checked, but set elsewhere (not shown in the form) */ hidden?: boolean }
  | { key: string; label: string; type: 'select'; default: string; options: { value: string; label: string }[] }
  | { key: string; label: string; type: 'list'; default: string[]; placeholder?: string };

/** Plugin catalog groups (Settings > Plugins). */
export const CATEGORIES = {
  chat: 'Chat', voice: 'Voice & streaming', presence: 'Status & games', appearance: 'Appearance & profiles', privacy: 'Privacy & notifications', tools: 'Tools',
} as const;
export type Category = keyof typeof CATEGORIES;

export interface BuiltinDef {
  id: string;
  name: string;
  category: Category;
  description: string;
  /** shown under the description when the plugin depends on another one */
  note?: string;
  settings: SettingDef[];
}

export interface BuiltinState { enabled: boolean; settings: Record<string, SettingValue> }

/**
 * Platform support of each built-in plugin. Anything not listed works the same on every platform (it runs in
 * the Discord page, or uses only Electron features that exist everywhere). An unsupported plugin cannot be
 * turned on and is never started.
 */
export type SupportLevel = 'supported' | 'partial' | 'unsupported' | 'needs-deps';
export interface Support { level: SupportLevel; reason?: string }
export type Os = 'win32' | 'linux';
const SUPPORT: Partial<Record<Os, Record<string, Support>>> = {
  linux: {
    streamPresets: { level: 'partial', reason: 'Saved setups and the hardware encoding check work. Shares have no system sound: Electron captures it on Windows only.' },
    voiceOverlay: { level: 'partial', reason: 'Needs a desktop with compositing for transparency (Cinnamon, GNOME, KDE have it). On Wayland the overlay cannot be placed in a corner or kept above full-screen games.' },
    gameDetection: { level: 'supported', reason: 'Detects native Linux games and Windows games running through Steam Proton or Wine.' },
  },
  win32: {
    noMiddleClickPaste: { level: 'unsupported', reason: 'Middle-click paste only exists on Linux.' },
  },
};
export function supportOn(id: string, os: Os): Support {
  return SUPPORT[os]?.[id] ?? { level: 'supported' };
}

export const BUILTINS: BuiltinDef[] = [
  {
    id: 'accountPanelServerProfile', name: 'AccountPanelServerProfile', category: 'presence',
    description: 'Right click your account panel in the bottom left to view your profile in the current server',
    settings: [],
  },
  {
    id: 'autoDndWhilePlaying', name: 'AutoDNDWhilePlaying', category: 'presence',
    description: 'Automatically updates your online status (online, idle, dnd) when launching games',
    note: 'Uses the games found by GameDetection.',
    settings: [
      { key: 'status', label: 'Status while playing', type: 'select', default: 'dnd', options: [
        { value: 'dnd', label: 'Do Not Disturb' }, { value: 'idle', label: 'Idle' }, { value: 'invisible', label: 'Invisible' }] },
    ],
  },
  {
    id: 'callTimer', name: 'CallTimer', category: 'voice',
    description: 'Adds a timer to vcs',
    settings: [{ key: 'format', label: 'Format', type: 'select', default: 'stopwatch', options: [
      { value: 'stopwatch', label: '01:02:03' }, { value: 'human', label: '1h 2m 3s' }] }],
  },
  {
    id: 'connectionDoctor', name: 'ConnectionDoctor', category: 'voice',
    description: 'Live network check for calls: ping, packet loss, jitter, voice server, drops, with plain advice.',
    note: 'In the ZERO panel (Ctrl+Shift+L) › Connection. Reads Discord\'s own call numbers; "Copy report" leaves out addresses and names.',
    settings: [],
  },
  {
    id: 'crashHandler', name: 'CrashHandler', category: 'tools',
    description: 'Utility plugin for handling and possibly recovering from crashes without a restart',
    note: 'Reloads Discord when its "Something went wrong" screen appears (at most 3 times in 10 minutes).',
    settings: [],
  },
  {
    id: 'customRpc', name: 'CustomRPC', category: 'presence',
    description: 'Add a fully customisable Rich Presence (Game status) to your Discord profile',
    note: 'Visible to others only while "Share your activity" is on (see GameActivityToggle).',
    settings: [
      { key: 'type', label: 'Activity type', type: 'select', default: '0', options: [
        { value: '0', label: 'Playing' }, { value: '2', label: 'Listening to' }, { value: '3', label: 'Watching' }, { value: '5', label: 'Competing in' }] },
      { key: 'name', label: 'Name', type: 'text', default: 'ZERO', max: 128, placeholder: 'Required' },
      { key: 'details', label: 'Details (first line)', type: 'text', default: '', max: 128 },
      { key: 'state', label: 'State (second line)', type: 'text', default: '', max: 128 },
      { key: 'appId', label: 'Application ID (optional, for images)', type: 'text', default: '', max: 20, placeholder: 'Digits only' },
      { key: 'largeImage', label: 'Large image key (an asset name of that application)', type: 'text', default: '', max: 128 },
      { key: 'elapsed', label: 'Show elapsed time', type: 'bool', default: true },
    ],
  },
  {
    id: 'gameActivityToggle', name: 'GameActivityToggle', category: 'presence',
    description: 'Adds a button next to the mic and deafen button to toggle game activity.',
    settings: [],
  },
  {
    id: 'gameDetection', name: 'GameDetection', category: 'presence',
    description: 'Detects the games you are running and shows them on your profile, like the Discord desktop app',
    note: 'Checks the list of running programs every 15 seconds while enabled.',
    settings: [],
  },
  {
    id: 'ignoreActivities', name: 'IgnoreActivities', category: 'presence',
    description: 'Ignore activities from showing up on your status ONLY. You can configure which ones are specifically ignored.',
    note: 'One game name per line, as shown on your profile.',
    settings: [{ key: 'ignored', label: 'Ignored games', type: 'list', default: [], placeholder: 'e.g. Valorant' }],
  },
  {
    id: 'micStudio', name: 'MicStudio', category: 'voice',
    description: 'Test your microphone live: level, clipping, background noise, sensitivity check. Save and switch voice setting profiles.',
    note: 'In the ZERO panel (Ctrl+Shift+L) › Mic. The test stays on your PC and is never recorded. Profiles apply your Discord voice settings with Discord\'s own actions.',
    settings: [],
  },
  {
    id: 'messageLogger', name: 'MessageLogger', category: 'chat',
    description: 'Temporarily logs deleted and edited messages.',
    note: 'Kept in memory only, cleared when ZERO restarts.',
    settings: [
      { key: 'ignoreSelf', label: 'Ignore my own messages', type: 'bool', default: true },
      { key: 'ignoreBots', label: 'Ignore bots', type: 'bool', default: false },
      { key: 'logEdits', label: 'Show previous versions of edited messages', type: 'bool', default: true },
    ],
  },
  {
    id: 'messageReminder', name: 'MessageReminder', category: 'chat',
    description: 'Right click a message › Remind me: in 10 minutes, tomorrow, next week. ZERO brings you back to the message.',
    note: 'Reminders ring while ZERO is running (one that was due while it was closed rings at the next start). Listed in the ZERO panel (Ctrl+Shift+L). Saved on this PC only.',
    settings: [],
  },
  {
    id: 'platformIndicators', name: 'PlatformIndicators', category: 'presence',
    description: 'Adds platform indicators (Desktop, Mobile, Web...) to users',
    settings: [
      { key: 'memberList', label: 'Member list', type: 'bool', default: true },
      { key: 'messages', label: 'Messages', type: 'bool', default: true },
      { key: 'dms', label: 'Direct messages list', type: 'bool', default: true },
    ],
  },
  {
    id: 'privacyMode', name: 'PrivacyMode', category: 'privacy',
    description: 'Ctrl+Shift+H blurs names, avatars and message previews before you share your screen.',
    note: 'A red badge shows while it is on. Nothing is changed on your account.',
    settings: [
      { key: 'names', label: 'Blur names', type: 'bool', default: true },
      { key: 'avatars', label: 'Blur avatars', type: 'bool', default: true },
      { key: 'previews', label: 'Blur statuses and previews (DM list, activities)', type: 'bool', default: true },
      { key: 'messages', label: 'Blur message text, images and embeds', type: 'bool', default: false },
      { key: 'notifications', label: 'Hide names and text in desktop notifications', type: 'bool', default: true },
      { key: 'hover', label: 'Show a blurred item while the mouse is over it', type: 'bool', default: false },
      { key: 'autoStream', label: 'Turn on by itself while you share your screen', type: 'bool', default: false },
    ],
  },
  {
    id: 'quickNotes', name: 'QuickNotes', category: 'tools',
    description: 'A small notepad inside ZERO: notes, lists, links, from any server.',
    note: 'In the ZERO panel (Ctrl+Shift+L, or the button in the channel header). Saved on this PC only.',
    settings: [],
  },
  {
    id: 'smartBookmarks', name: 'SmartBookmarks', category: 'chat',
    description: 'Save messages, images, links and files into your own collections, and search them all.',
    note: 'Right click a message › Save message. Browse in the ZERO panel (Ctrl+Shift+L). Saved on this PC only; Discord image links can expire, the message link stays.',
    settings: [],
  },
  {
    id: 'smartAudioFocus', name: 'SmartAudioFocus', category: 'voice',
    description: 'Lowers or silences chosen Discord sounds while you are in a call, streaming or gaming.',
    note: 'Incoming call ringing is never changed. Only Discord\'s own sounds are affected, never voices or streams.',
    settings: [
      { key: 'when', label: 'When', type: 'select', default: 'call', options: [
        { value: 'call', label: 'In a call or streaming' }, { value: 'stream', label: 'Only while streaming' }, { value: 'game', label: 'While a game runs or streaming (GameDetection)' }] },
      { key: 'messages', label: 'Message sounds', type: 'select', default: 'quiet', options: [{ value: 'normal', label: 'Normal' }, { value: 'quiet', label: 'Quieter' }, { value: 'mute', label: 'Silent' }] },
      { key: 'mentions', label: 'Mention sounds', type: 'select', default: 'normal', options: [{ value: 'normal', label: 'Normal' }, { value: 'quiet', label: 'Quieter' }, { value: 'mute', label: 'Silent' }] },
      { key: 'voice', label: 'People joining or leaving the call', type: 'select', default: 'normal', options: [{ value: 'normal', label: 'Normal' }, { value: 'quiet', label: 'Quieter' }, { value: 'mute', label: 'Silent' }] },
      { key: 'streams', label: 'Stream start, stop and viewers', type: 'select', default: 'quiet', options: [{ value: 'normal', label: 'Normal' }, { value: 'quiet', label: 'Quieter' }, { value: 'mute', label: 'Silent' }] },
      { key: 'self', label: 'Your mute, deafen and push-to-talk', type: 'select', default: 'normal', options: [{ value: 'normal', label: 'Normal' }, { value: 'quiet', label: 'Quieter' }, { value: 'mute', label: 'Silent' }] },
      { key: 'level', label: 'How quiet is "Quieter"', type: 'select', default: '25', options: [
        { value: '50', label: 'Half volume' }, { value: '25', label: 'A quarter' }, { value: '10', label: 'Barely audible' }] },
    ],
  },
  {
    id: 'smartText', name: 'SmartText', category: 'chat',
    description: 'Saved replies with variables. Type ;; in a message box to insert one.',
    note: 'Variables: {me}, {user} (the person in a DM, or the one you are replying to), {channel}, {server}, {date}, {time}. Inserted into the box, never sent for you. Manage them in the ZERO panel (Ctrl+Shift+L).',
    settings: [],
  },
  {
    id: 'streamPresets', name: 'StreamPresets', category: 'voice',
    description: 'Saved screen-share setups in ZERO\'s picker: one click shares the same screen or app, with or without sound.',
    note: 'The picker also reopens on your last source and says whether your graphics card encodes the stream. Resolution and frame rate stay in Discord\'s stream menu, under its own Nitro rules.',
    settings: [],
  },
  {
    id: 'voiceAnalytics', name: 'VoiceAnalytics', category: 'voice',
    description: 'A history of your calls: duration, ping, packet loss, voice server changes and drops.',
    note: 'Numbers only, kept on this PC (last 200 calls). Never audio, never who was in the call. In the ZERO panel › Calls.',
    settings: [],
  },
  {
    id: 'chatFilters', name: 'ChatFilters', category: 'chat',
    description: 'Hide, fold or dim messages by word, person or bots, only on your screen.',
    note: 'Nothing is deleted or reported: the messages stay in Discord and a folded one opens with a click.',
    settings: [
      { key: 'words', label: 'Messages containing (one word or phrase per line)', type: 'list', default: [], placeholder: 'spoiler\nleague of legends' },
      { key: 'people', label: 'Messages from (user names or IDs, one per line)', type: 'list', default: [] },
      { key: 'bots', label: 'Messages from bots', type: 'bool', default: false },
      { key: 'mode', label: 'Filtered messages are', type: 'select', default: 'collapse', options: [
        { value: 'collapse', label: 'Folded (click to show)' }, { value: 'dim', label: 'Dimmed' }, { value: 'hide', label: 'Hidden' }] },
      { key: 'keepMentions', label: 'Never filter a message that mentions you', type: 'bool', default: true },
    ],
  },
  {
    id: 'clipboardManager', name: 'ClipboardManager', category: 'tools',
    description: 'A short history of what you copy in ZERO, to copy again or insert into a message.',
    note: 'Only copies made inside ZERO, kept in memory: the list is gone when Discord reloads or ZERO closes. In the ZERO panel › Clipboard.',
    settings: [
      { key: 'max', label: 'Keep', type: 'select', default: '30', options: [{ value: '15', label: 'Last 15' }, { value: '30', label: 'Last 30' }, { value: '50', label: 'Last 50' }] },
      { key: 'menus', label: 'Also keep what Discord\'s menus copy (Copy Text, Copy Link)', type: 'bool', default: true },
    ],
  },
  {
    id: 'downloadManager', name: 'DownloadManager', category: 'tools',
    description: 'Lists the files you download from Discord, with their progress, and finds them in their folder.',
    note: 'In the ZERO panel › Downloads. Pictures, videos, sound, PDF and text open directly; other files are only shown in their folder.',
    settings: [
      { key: 'folder', label: 'Where files go', type: 'select', default: 'ask', options: [{ value: 'ask', label: 'Ask every time' }, { value: 'downloads', label: 'Straight to the Downloads folder' }] },
    ],
  },
  {
    id: 'inlineTranslator', name: 'InlineTranslator', category: 'chat',
    description: 'Right click a message › Translate: the translation shows under it.',
    note: 'Only the text of the message you pick is sent, to the MyMemory translation service (api.mymemory.translated.net), and nothing else. Up to 500 characters per message.',
    settings: [
      { key: 'to', label: 'Translate into', type: 'select', default: 'en', options: [{ value: 'en', label: 'English' }, { value: 'fr', label: 'French' }, { value: 'es', label: 'Spanish' }, { value: 'de', label: 'German' }, { value: 'it', label: 'Italian' }, { value: 'pt', label: 'Portuguese' }, { value: 'nl', label: 'Dutch' }, { value: 'pl', label: 'Polish' }, { value: 'tr', label: 'Turkish' }, { value: 'ru', label: 'Russian' }, { value: 'uk', label: 'Ukrainian' }, { value: 'ar', label: 'Arabic' }, { value: 'ja', label: 'Japanese' }, { value: 'ko', label: 'Korean' }, { value: 'zh-CN', label: 'Chinese (simplified)' }] },
    ],
  },
  {
    id: 'messageStats', name: 'MessageStatistics', category: 'chat',
    description: 'Your own activity: messages you send each day, DMs and mentions received, your most active channels.',
    note: 'Counted on this PC from the moment it is on, numbers only (never message text). In the ZERO panel › Stats.',
    settings: [],
  },
  {
    id: 'multiPanel', name: 'MultiPanel', category: 'tools',
    description: 'Keep a second channel open beside the main one (split view).',
    note: 'The button next to the ZERO panel button pins the channel you are in to the right. The side panel is a second Discord page: it uses more memory (about 200 MB).',
    settings: [
      { key: 'width', label: 'Side panel width', type: 'select', default: '40', options: [{ value: '33', label: 'A third' }, { value: '40', label: '40%' }, { value: '50', label: 'Half' }] },
    ],
  },
  {
    id: 'notificationProfiles', name: 'NotificationProfiles', category: 'privacy',
    description: 'Quiet hours and focus rules for Discord\'s desktop notifications: while gaming, streaming or in a call.',
    note: 'Only the popups are held back, your Discord settings are not changed. For sounds, see SmartAudioFocus.',
    settings: [
      { key: 'quiet', label: 'Quiet hours', type: 'bool', default: false },
      { key: 'from', label: 'Quiet from', type: 'select', default: '23', options: [{ value: '0', label: '00:00' }, { value: '1', label: '01:00' }, { value: '2', label: '02:00' }, { value: '3', label: '03:00' }, { value: '4', label: '04:00' }, { value: '5', label: '05:00' }, { value: '6', label: '06:00' }, { value: '7', label: '07:00' }, { value: '8', label: '08:00' }, { value: '9', label: '09:00' }, { value: '10', label: '10:00' }, { value: '11', label: '11:00' }, { value: '12', label: '12:00' }, { value: '13', label: '13:00' }, { value: '14', label: '14:00' }, { value: '15', label: '15:00' }, { value: '16', label: '16:00' }, { value: '17', label: '17:00' }, { value: '18', label: '18:00' }, { value: '19', label: '19:00' }, { value: '20', label: '20:00' }, { value: '21', label: '21:00' }, { value: '22', label: '22:00' }, { value: '23', label: '23:00' }] },
      { key: 'to', label: 'Quiet until', type: 'select', default: '8', options: [{ value: '0', label: '00:00' }, { value: '1', label: '01:00' }, { value: '2', label: '02:00' }, { value: '3', label: '03:00' }, { value: '4', label: '04:00' }, { value: '5', label: '05:00' }, { value: '6', label: '06:00' }, { value: '7', label: '07:00' }, { value: '8', label: '08:00' }, { value: '9', label: '09:00' }, { value: '10', label: '10:00' }, { value: '11', label: '11:00' }, { value: '12', label: '12:00' }, { value: '13', label: '13:00' }, { value: '14', label: '14:00' }, { value: '15', label: '15:00' }, { value: '16', label: '16:00' }, { value: '17', label: '17:00' }, { value: '18', label: '18:00' }, { value: '19', label: '19:00' }, { value: '20', label: '20:00' }, { value: '21', label: '21:00' }, { value: '22', label: '22:00' }, { value: '23', label: '23:00' }] },
      { key: 'gaming', label: 'Hold notifications while a game runs (GameDetection)', type: 'bool', default: true },
      { key: 'streaming', label: 'Hold notifications while you share your screen', type: 'bool', default: true },
      { key: 'calls', label: 'Hold notifications while you are in a call', type: 'bool', default: false },
      { key: 'dms', label: 'Still show direct messages', type: 'bool', default: true },
      { key: 'allow', label: 'Always show notifications from (names, one per line)', type: 'list', default: [] },
    ],
  },
  {
    id: 'themeStudio', name: 'ThemeStudio', category: 'appearance',
    description: 'Builds a full color palette from two colors, checks that text stays readable and fixes it in one click.',
    note: 'In ZERO Settings › Colors. It only writes colors of your own theme: no code, nothing from the internet.',
    settings: [],
  },
  {
    id: 'voiceOverlay', name: 'VoiceOverlay', category: 'voice',
    description: 'A small always-on-top list of who is in your call and who is talking, over your games.',
    note: 'Shown only while you are in a call. Clicks go through it. Works over windowed and borderless games, not exclusive fullscreen. "Move the overlay" lets you drag it anywhere, and the style settings change its look.',
    settings: [
      { key: 'corner', label: 'Position', type: 'select', default: 'tl', options: [{ value: 'tl', label: 'Top left' }, { value: 'tr', label: 'Top right' }, { value: 'bl', label: 'Bottom left' }, { value: 'br', label: 'Bottom right' }, { value: 'custom', label: 'Where I moved it' }] },
      { key: 'pos', label: 'Moved position', type: 'text', default: '', max: 24, hidden: true },
      { key: 'show', label: 'Show', type: 'select', default: 'all', options: [{ value: 'all', label: 'Everyone in the call' }, { value: 'speaking', label: 'Only who is talking' }] },
      { key: 'size', label: 'Size', type: 'select', default: 'normal', options: [{ value: 'small', label: 'Small' }, { value: 'normal', label: 'Normal' }, { value: 'large', label: 'Large' }] },
      { key: 'style', label: 'Style', type: 'select', default: 'card', options: [{ value: 'card', label: 'Card' }, { value: 'pills', label: 'One bubble per person' }, { value: 'minimal', label: 'Text only' }] },
      { key: 'bg', label: 'Background', type: 'select', default: 'dark', options: [{ value: 'dark', label: 'Dark' }, { value: 'black', label: 'Black' }, { value: 'theme', label: 'My ZERO theme' }, { value: 'light', label: 'Light' }] },
      { key: 'opacity', label: 'Background opacity', type: 'select', default: '70', options: [{ value: '100', label: '100 %' }, { value: '85', label: '85 %' }, { value: '70', label: '70 %' }, { value: '50', label: '50 %' }, { value: '30', label: '30 %' }] },
      { key: 'speak', label: 'Speaking color', type: 'select', default: 'green', options: [{ value: 'green', label: 'Green' }, { value: 'theme', label: 'My theme accent' }, { value: 'blue', label: 'Blue' }, { value: 'purple', label: 'Purple' }, { value: 'gold', label: 'Gold' }, { value: 'white', label: 'White' }] },
      { key: 'channel', label: 'Show the channel name', type: 'bool', default: true },
    ],
  },
  {
    id: 'workspaceProfiles', name: 'WorkspaceProfiles', category: 'appearance',
    description: 'Save your theme, layout, performance profile and plugins as a workspace ("Gaming", "Work"...) and switch in one click.',
    note: 'In ZERO Settings › Workspaces, and in the tray menu.',
    settings: [],
  },
  {
    id: 'zeroDashboard', name: 'ZERO Dashboard', category: 'tools',
    description: 'A home tab in the ZERO panel: next reminders, saved messages, pinned notes, your last call and today\'s stats.',
    note: 'It shows what the other plugins keep, only for the ones that are on.',
    settings: [],
  },

  // ---- from Vencord's catalog, rebuilt for ZERO (ideas only, no Vencord code)
  // Chat: what you send
  {
    id: 'clearUrls', name: 'ClearURLs', category: 'chat',
    description: 'Automatically removes tracking elements from URLs you send',
    note: 'utm_*, fbclid, gclid, YouTube and Spotify "si", X "s/t", Amazon "ref"… Links in code blocks are left alone. Also applies when you edit a message.',
    settings: [],
  },
  {
    id: 'textReplace', name: 'TextReplace', category: 'chat',
    description: 'Replace text in your messages as you send them',
    note: 'One rule per line: "brb => be right back". A rule written "/pattern/ => text" is a regular expression ($1 for groups). Code blocks are left alone.',
    settings: [{ key: 'rules', label: 'Rules', type: 'list', default: [], placeholder: 'brb => be right back\n/(\\d+)e/ => $1€' }],
  },
  {
    id: 'sendTimestamps', name: 'SendTimestamps', category: 'chat',
    description: 'Send timestamps easily: write <t:15:30> and everyone sees that time in their own time zone',
    note: 'Works with <t:15:30>, <t:3pm>, <t:18h>, <t:tomorrow 9:00>, <t:2026-12-24 18:00>, <t:+2h>, <t:+45m>. Add a style after a bar: <t:15:30|R> ("in 3 hours").',
    settings: [],
  },
  {
    id: 'unindent', name: 'Unindent', category: 'chat',
    description: 'Trims leading indentation from codeblocks you send',
    settings: [],
  },
  {
    id: 'silentMessageToggle', name: 'SilentMessageToggle', category: 'chat',
    description: 'Adds a button to the chat bar to send silent messages (no push or desktop notification for others)',
    settings: [{ key: 'persist', label: 'Stay on after sending', type: 'bool', default: false }],
  },
  {
    id: 'characterCounter', name: 'CharacterCounter', category: 'chat',
    description: 'Adds a character counter to the chat input, red when the message is too long to send',
    settings: [{ key: 'always', label: 'Show it always (otherwise only past 75 % of the limit)', type: 'bool', default: true }],
  },
  {
    id: 'noReplyMention', name: 'NoReplyMention', category: 'chat',
    description: 'Disables reply pings by default',
    note: 'You can still turn the ping back on for one reply with Discord\'s @ button.',
    settings: [
      { key: 'except', label: 'Always ping these people (names or IDs, one per line)', type: 'list', default: [] },
      { key: 'invert', label: 'Invert: ping by default, never ping the people listed', type: 'bool', default: false },
    ],
  },
  {
    id: 'quickReply', name: 'QuickReply', category: 'chat',
    description: 'Reply to (Ctrl + ↑/↓) and edit (Ctrl + Shift + ↑/↓) messages via keybinds',
    note: 'In the message box. Going past the newest message cancels the reply. Respects NoReplyMention.',
    settings: [{ key: 'ping', label: 'Ping when replying this way', type: 'select', default: 'discord', options: [{ value: 'discord', label: 'Like Discord (or NoReplyMention)' }, { value: 'no', label: 'Never' }] }],
  },
  {
    id: 'messageClickActions', name: 'MessageClickActions', category: 'chat',
    description: 'Double click a message to reply (or edit your own), hold Backspace and click your own message to delete it',
    settings: [
      { key: 'reply', label: 'Double click: reply to others, edit mine', type: 'bool', default: true },
      { key: 'delete', label: 'Backspace + click deletes my own message (no confirmation)', type: 'bool', default: false },
    ],
  },
  {
    id: 'viewRaw', name: 'ViewRaw', category: 'chat',
    description: 'Copy and view the raw content and data of any message',
    note: 'Right click a message › View raw. Shows the text exactly as typed (markdown, mentions, emoji codes) and its data, without addresses or tokens.',
    settings: [],
  },
  {
    id: 'quickMention', name: 'QuickMention', category: 'chat',
    description: 'Right click a message › Mention: puts the author\'s mention in your message box',
    settings: [],
  },
  {
    id: 'hideMedia', name: 'HideMedia', category: 'chat',
    description: 'Hide the attachments and embeds of single messages (right click › Hide media)',
    note: 'Only on your screen, until Discord reloads.',
    settings: [],
  },
  {
    id: 'revealAllSpoilers', name: 'RevealAllSpoilers', category: 'chat',
    description: 'Reveal all spoilers in a message by Ctrl-clicking one, or in the whole chat with Ctrl+Shift-click',
    settings: [],
  },
  {
    id: 'replyTimestamp', name: 'ReplyTimestamp', category: 'chat',
    description: 'Shows when the message being replied to was sent, on reply previews',
    settings: [],
  },
  {
    id: 'noBlockedMessages', name: 'NoBlockedMessages', category: 'chat',
    description: 'Hides all blocked messages from chat completely (no "1 blocked message" bar)',
    note: 'Only on your screen: the messages stay in Discord. Turn it off to see them again (after reopening the channel).',
    settings: [{ key: 'ignored', label: 'Also hide messages of people you ignore', type: 'bool', default: true }],
  },
  {
    id: 'noMaskedUrlPaste', name: 'NoMaskedUrlPaste', category: 'chat',
    description: 'Pasting a link while text is selected replaces the text, instead of making a masked link',
    settings: [],
  },
  {
    id: 'copyFileContents', name: 'CopyFileContents', category: 'chat',
    description: 'Adds a Copy button to text file attachments (.txt, .json, .js, .py, .log…)',
    note: 'Files up to 1 MB. The file comes from Discord\'s own servers, like its preview.',
    settings: [],
  },
  {
    id: 'silentTyping', name: 'SilentTyping', category: 'chat',
    description: 'Hide that you are typing',
    note: 'Others no longer see "… is typing" for you. Your messages are sent normally.',
    settings: [],
  },
  {
    id: 'jumpToTop', name: 'JumpToTop', category: 'chat',
    description: 'Adds a button to the channel header to jump to the first message',
    settings: [],
  },
  {
    id: 'typingIndicator', name: 'TypingIndicator', category: 'chat',
    description: 'Shows a typing indicator next to channels and DMs where someone is typing',
    settings: [
      { key: 'dms', label: 'Direct messages', type: 'bool', default: true },
      { key: 'muted', label: 'Also in muted channels', type: 'bool', default: false },
    ],
  },
  {
    id: 'showMeYourName', name: 'ShowMeYourName', category: 'chat',
    description: 'Display usernames next to nicknames in chat',
    settings: [{ key: 'mode', label: 'Show', type: 'select', default: 'nick-user', options: [
      { value: 'nick-user', label: 'Nickname (username)' }, { value: 'user-nick', label: 'Username (nickname)' }, { value: 'user', label: 'Username only' }] }],
  },
  {
    id: 'ircColors', name: 'IrcColors', category: 'appearance',
    description: 'Makes username colors in chat unique, like in IRC clients',
    settings: [{ key: 'all', label: 'Also for people with a role color', type: 'bool', default: false }],
  },
  {
    id: 'fixCodeblockGap', name: 'FixCodeblockGap', category: 'appearance',
    description: 'Removes the gap between codeblocks and text below it',
    settings: [],
  },
  {
    id: 'noTypingAnimation', name: 'NoTypingAnimation', category: 'appearance',
    description: 'Disables the CPU-intensive typing dots animation',
    settings: [],
  },

  // Voice
  {
    id: 'vcNarrator', name: 'VcNarrator', category: 'voice',
    description: 'Announces when users join, leave, or move voice channels via narrator',
    note: 'Uses your system\'s speech voices, offline.',
    settings: [
      { key: 'joins', label: 'Joins and leaves', type: 'bool', default: true },
      { key: 'moves', label: 'Moves to another channel', type: 'bool', default: true },
      { key: 'self', label: 'My own mute and deafen', type: 'bool', default: false },
      { key: 'names', label: 'Say', type: 'select', default: 'display', options: [{ value: 'display', label: 'Display names' }, { value: 'user', label: 'Usernames' }] },
      { key: 'rate', label: 'Speed', type: 'select', default: '1.1', options: [{ value: '0.8', label: 'Slow' }, { value: '1.1', label: 'Normal' }, { value: '1.5', label: 'Fast' }] },
    ],
  },
  {
    id: 'voiceChatDoubleClick', name: 'VoiceChatDoubleClick', category: 'voice',
    description: 'Join voice chats via double click instead of single click',
    settings: [],
  },
  {
    id: 'userVoiceShow', name: 'UserVoiceShow', category: 'voice',
    description: 'Shows an indicator when a user is in a Voice Channel (member list, DMs, messages)',
    note: 'Hover it to see the channel; click to open it (without joining).',
    settings: [
      { key: 'memberList', label: 'Member list', type: 'bool', default: true },
      { key: 'dms', label: 'Direct messages list', type: 'bool', default: true },
      { key: 'messages', label: 'Next to names in chat', type: 'bool', default: false },
    ],
  },
  {
    id: 'streamerModeOnStream', name: 'StreamerModeOnStream', category: 'privacy',
    description: 'Automatically enables streamer mode when you start streaming in Discord, and turns it off after',
    settings: [],
  },
  {
    id: 'notificationVolume', name: 'NotificationVolume', category: 'voice',
    description: 'Save your ears and set a separate volume for notifications and in-app sounds',
    note: 'Never changes voices or streams. Works together with SmartAudioFocus.',
    settings: [{ key: 'volume', label: 'Sound volume', type: 'select', default: '50', options: [
      { value: '100', label: '100 %' }, { value: '75', label: '75 %' }, { value: '50', label: '50 %' }, { value: '35', label: '35 %' }, { value: '20', label: '20 %' }, { value: '10', label: '10 %' }, { value: '5', label: '5 %' }] }],
  },
  {
    id: 'onePingPerDm', name: 'OnePingPerDM', category: 'privacy',
    description: 'If someone sends you several DMs in a row, you only hear one ping until you read them',
    settings: [{ key: 'groups', label: 'Also in group DMs', type: 'bool', default: true }],
  },

  // Status
  {
    id: 'customIdle', name: 'CustomIdle', category: 'presence',
    description: 'Allows you to set the time before Discord goes idle (or disable auto-idle)',
    settings: [{ key: 'minutes', label: 'Go idle after', type: 'select', default: '30', options: [
      { value: '10', label: '10 minutes (Discord)' }, { value: '20', label: '20 minutes' }, { value: '30', label: '30 minutes' }, { value: '60', label: '1 hour' }, { value: '120', label: '2 hours' }, { value: 'never', label: 'Never' }] }],
  },

  // Appearance
  {
    id: 'colorSighted', name: 'ColorSighted', category: 'appearance',
    description: 'Removes the colorblind-friendly icons from statuses, just like 2015-2017 Discord',
    settings: [],
  },
  {
    id: 'blurNsfw', name: 'BlurNSFW', category: 'appearance',
    description: 'Blur attachments in NSFW channels until hovered',
    settings: [{ key: 'amount', label: 'Blur', type: 'select', default: '24', options: [{ value: '10', label: 'Light' }, { value: '24', label: 'Strong' }, { value: '48', label: 'Opaque' }] }],
  },
  {
    id: 'imageFilename', name: 'ImageFilename', category: 'appearance',
    description: 'Display the file name of images & GIFs as a tooltip when hovering over them',
    settings: [],
  },
  {
    id: 'alwaysAnimate', name: 'AlwaysAnimate', category: 'appearance',
    description: 'Animates animated avatars, server icons and banners all the time, not only on hover',
    note: 'Uses a little more CPU and data. The "Pause when unfocused" performance option still pauses them in the background.',
    settings: [],
  },
  {
    id: 'themeAttributes', name: 'ThemeAttributes', category: 'appearance',
    description: 'Adds data attributes to messages and members for theming (data-author-id, data-is-self, data-user-id…)',
    note: 'For theme authors: e.g. li[data-author-id="…"] in your CSS.',
    settings: [],
  },
  {
    id: 'memberCount', name: 'MemberCount', category: 'appearance',
    description: 'Shows the number of online members, total members, and users in voice channels on top of the member list',
    settings: [{ key: 'voice', label: 'Also show people in voice', type: 'bool', default: true }],
  },
  {
    id: 'serverListIndicators', name: 'ServerListIndicators', category: 'appearance',
    description: 'Add online friend count or server count in the server list',
    settings: [{ key: 'show', label: 'Show', type: 'select', default: 'both', options: [{ value: 'friends', label: 'Online friends' }, { value: 'servers', label: 'Servers' }, { value: 'both', label: 'Both' }] }],
  },
  {
    id: 'imageZoom', name: 'ImageZoom', category: 'appearance',
    description: 'Lets you zoom in to images and gifs in the viewer. Scroll to zoom, Shift + scroll to change the lens size',
    settings: [
      { key: 'zoom', label: 'Starting zoom', type: 'select', default: '2', options: [{ value: '1.5', label: '1.5×' }, { value: '2', label: '2×' }, { value: '3', label: '3×' }, { value: '5', label: '5×' }] },
      { key: 'square', label: 'Square lens', type: 'bool', default: false },
      { key: 'hold', label: 'Only while the mouse button is held', type: 'bool', default: false },
    ],
  },
  {
    id: 'pictureInPicture', name: 'PictureInPicture', category: 'appearance',
    description: 'Adds a picture in picture button to videos in chat',
    settings: [],
  },

  // Privacy
  {
    id: 'noTrack', name: 'NoTrack', category: 'privacy',
    description: 'Disable Discord\'s tracking (analytics/\'science\'), metrics and Sentry crash reporting',
    note: 'ZERO blocks those requests before they leave your PC. Nothing else is changed.',
    settings: [],
  },

  // Tools
  {
    id: 'openInApp', name: 'OpenInApp', category: 'tools',
    description: 'Open links in their respective apps instead of your browser',
    settings: [
      { key: 'spotify', label: 'Spotify', type: 'bool', default: true },
      { key: 'steam', label: 'Steam', type: 'bool', default: true },
      { key: 'epic', label: 'Epic Games', type: 'bool', default: false },
      { key: 'tidal', label: 'Tidal', type: 'bool', default: false },
      { key: 'apple', label: 'Apple Music (iTunes)', type: 'bool', default: false },
    ],
  },
  {
    id: 'replaceGoogleSearch', name: 'ReplaceGoogleSearch', category: 'tools',
    description: 'Replaces the Google search (right click selected text › Search with Google) with another engine',
    settings: [{ key: 'engine', label: 'Search with', type: 'select', default: 'duckduckgo', options: [
      { value: 'duckduckgo', label: 'DuckDuckGo' }, { value: 'brave', label: 'Brave Search' }, { value: 'startpage', label: 'Startpage' }, { value: 'ecosia', label: 'Ecosia' },
      { value: 'qwant', label: 'Qwant' }, { value: 'bing', label: 'Bing' }, { value: 'kagi', label: 'Kagi' }, { value: 'yandex', label: 'Yandex' }] }],
  },
  {
    id: 'reverseImageSearch', name: 'ReverseImageSearch', category: 'tools',
    description: 'Adds image search to the right click menu of images',
    note: 'The image link (not the file) opens in your browser on the search site you pick.',
    settings: [{ key: 'engine', label: 'Engines in the menu', type: 'select', default: 'all', options: [
      { value: 'all', label: 'All' }, { value: 'google', label: 'Google Lens' }, { value: 'bing', label: 'Bing' }, { value: 'yandex', label: 'Yandex' }, { value: 'tineye', label: 'TinEye' }, { value: 'saucenao', label: 'SauceNAO' }, { value: 'iqdb', label: 'IQDB' }] }],
  },
  {
    id: 'copyEmojiMarkdown', name: 'CopyEmojiMarkdown', category: 'tools',
    description: 'Right click a custom emoji › Copy emoji markdown (<:name:id>)',
    settings: [],
  },
  {
    id: 'serverInfo', name: 'ServerInfo', category: 'tools',
    description: 'View info about the server you are in: owner, creation date, members, channels, roles, emojis, boosts',
    note: 'In the ZERO panel (Ctrl+Shift+L) › Server.',
    settings: [],
  },
  {
    id: 'noF1', name: 'NoF1', category: 'tools',
    description: 'Disables the F1 help bind',
    settings: [],
  },
  {
    id: 'noMiddleClickPaste', name: 'NoMiddleClickPaste', category: 'tools',
    description: 'Disable Linux middle-click paste in message boxes',
    settings: [],
  },

  // ---- second batch
  // People (right click a user: name, avatar, member list, DMs)
  {
    id: 'viewIcons', name: 'ViewIcons', category: 'appearance',
    description: 'Right click a user › View avatar, server avatar or banner, full size',
    note: 'Opens in a viewer inside Discord, with Save (downloads the file) and Copy link.',
    settings: [],
  },
  {
    id: 'copyUserUrls', name: 'CopyUserURLs', category: 'tools',
    description: 'Adds a "Copy user URL" option to the user context menu',
    settings: [],
  },
  {
    id: 'mutualGroupDms', name: 'MutualGroupDMs', category: 'chat',
    description: 'Right click a user › Mutual group DMs: the group chats you share with them',
    settings: [],
  },
  {
    id: 'showConnections', name: 'ShowConnections', category: 'appearance',
    description: 'Right click a user › Connections: their connected accounts (Steam, GitHub, Twitch…) with links',
    note: 'Discord loads someone\'s connections when their profile is opened: if the list is empty, click their name once.',
    settings: [],
  },
  {
    id: 'permissionsViewer', name: 'PermissionsViewer', category: 'tools',
    description: 'Right click a server member › Permissions: their roles and everything those roles allow',
    note: 'Server-wide permissions from roles. Channel overrides are not included.',
    settings: [],
  },
  {
    id: 'userMessagesPronouns', name: 'UserMessagesPronouns', category: 'chat',
    description: 'Adds pronouns next to names in chat',
    note: 'Shown for people whose profile Discord has already loaded (opened once).',
    settings: [],
  },
  // Chat
  {
    id: 'showTimeoutDuration', name: 'ShowTimeoutDuration', category: 'chat',
    description: 'Shows how much longer a user\'s timeout will last, next to their name in chat',
    settings: [],
  },
  {
    id: 'forceOwnerCrown', name: 'ForceOwnerCrown', category: 'appearance',
    description: 'Force the owner crown next to usernames even if the server is large',
    settings: [],
  },
  {
    id: 'roleColorEverywhere', name: 'RoleColorEverywhere', category: 'appearance',
    description: 'Adds the top role color to user mentions and to the people in voice channels',
    settings: [
      { key: 'mentions', label: 'Mentions', type: 'bool', default: true },
      { key: 'voice', label: 'Voice channel members', type: 'bool', default: true },
    ],
  },
  {
    id: 'mentionAvatars', name: 'MentionAvatars', category: 'appearance',
    description: 'Shows user avatars inside mentions',
    settings: [],
  },
  {
    id: 'messageLatency', name: 'MessageLatency', category: 'chat',
    description: 'Displays an indicator for messages that took a while to send',
    note: 'Compares when the sender\'s app made the message with when Discord received it.',
    settings: [{ key: 'seconds', label: 'Show from', type: 'select', default: '2', options: [{ value: '1', label: '1 second' }, { value: '2', label: '2 seconds' }, { value: '5', label: '5 seconds' }, { value: '10', label: '10 seconds' }] }],
  },
  {
    id: 'messageLinkEmbeds', name: 'MessageLinkEmbeds', category: 'chat',
    description: 'Adds a preview to messages that link another message',
    note: 'For messages Discord already has loaded; others show a button that opens them.',
    settings: [],
  },
  {
    id: 'iLoveSpam', name: 'iLoveSpam', category: 'chat',
    description: 'Do not hide messages from "likely spammers"',
    settings: [],
  },
  {
    id: 'pinDms', name: 'PinDMs', category: 'chat',
    description: 'Pin direct messages to the top of your DM list (right click a user › Pin DM)',
    note: 'Pinned DMs show in their own section above your DM list. Saved on this PC only.',
    settings: [],
  },
  {
    id: 'spotifyShareCommands', name: 'SpotifyShareCommands', category: 'chat',
    description: 'Share your current Spotify track, album or artist: send "/track", "/album" or "/artist" alone',
    note: 'The message is replaced by the link before it is sent. Needs Spotify linked to Discord and something playing.',
    settings: [],
  },
  // Notifications
  {
    id: 'relationshipNotifier', name: 'RelationshipNotifier', category: 'privacy',
    description: 'Notifies you when a friend, group chat, or server removes you',
    note: 'Only while ZERO is running. Removals you do yourself are not reported.',
    settings: [
      { key: 'friends', label: 'Friends', type: 'bool', default: true },
      { key: 'groups', label: 'Group chats', type: 'bool', default: true },
      { key: 'servers', label: 'Servers', type: 'bool', default: true },
      { key: 'desktop', label: 'Also as a desktop notification', type: 'bool', default: false },
    ],
  },
  {
    id: 'readAllNotificationsButton', name: 'ReadAllNotificationsButton', category: 'privacy',
    description: 'Read all server notifications with a single button click',
    note: 'A button at the top of the server list. Uses Discord\'s own "mark as read".',
    settings: [{ key: 'dms', label: 'Also mark direct messages as read', type: 'bool', default: false }],
  },
  {
    id: 'secretRingToneEnabler', name: 'SecretRingToneEnabler', category: 'voice',
    description: 'Always play the secret version of the Discord ringtone',
    settings: [],
  },
  // Files and pictures
  {
    id: 'betterUploadButton', name: 'BetterUploadButton', category: 'tools',
    description: 'Upload with a single click, open the menu with right click',
    settings: [],
  },
  {
    id: 'anonymiseFileNames', name: 'AnonymiseFileNames', category: 'privacy',
    description: 'Anonymise the names of files you upload',
    note: 'For files picked with the upload button. Files dragged in or pasted keep their name.',
    settings: [{ key: 'style', label: 'New name', type: 'select', default: 'random', options: [{ value: 'random', label: 'Random letters (k3j9x2ab.png)' }, { value: 'timestamp', label: 'Date and time (2026-11-29_14-03-22.png)' }, { value: 'image', label: '"image" / "file"' }] }],
  },
  {
    id: 'fixImagesQuality', name: 'FixImagesQuality', category: 'appearance',
    description: 'Improves quality of images by loading them at their original resolution',
    note: 'Uses more data and memory in channels with many pictures.',
    settings: [],
  },
  {
    id: 'oneko', name: 'oneko', category: 'appearance',
    description: 'cat follow mouse (real)',
    note: 'A small cat runs after your pointer and naps when it stops.',
    settings: [{ key: 'speed', label: 'Speed', type: 'select', default: '10', options: [{ value: '6', label: 'Lazy' }, { value: '10', label: 'Normal' }, { value: '16', label: 'Zoomies' }] }],
  },
  // ---- third batch: ideas from Equicord and BetterDiscord
  {
    id: 'writeUpperCase', name: 'WriteUpperCase', category: 'chat',
    description: 'Changes the first letter of each sentence in your messages to uppercase',
    note: 'Links, mentions, emojis, commands and code are left alone, and so are words like iPhone.',
    settings: [],
  },
  {
    id: 'normalizeMessageLinks', name: 'NormalizeMessageLinks', category: 'chat',
    description: 'Removes canary. and ptb. from the message links you send, so they open in everyone\'s normal Discord',
    settings: [],
  },
  {
    id: 'messageColors', name: 'MessageColors', category: 'chat',
    description: 'Shows a swatch for color codes like #FF0042 written in messages',
    note: 'Click a swatch to copy the code.',
    settings: [],
  },
  {
    id: 'toneIndicators', name: 'ToneIndicators', category: 'chat',
    description: 'Explains tone indicators like /j, /srs or /gen under the messages that use them',
    settings: [],
  },
  {
    id: 'unitConverter', name: 'UnitConverter', category: 'chat',
    description: 'Converts metric units to imperial and back (km, °C, kg, liters, km/h…)',
    note: 'Under the message, or from its right-click menu with "Convert units".',
    settings: [{ key: 'inline', label: 'Show conversions under messages', type: 'bool', default: true }],
  },
  {
    id: 'decodeBase64', name: 'DecodeBase64', category: 'tools',
    description: 'Decodes base64 text in a message from its right-click menu, and copies it',
    settings: [],
  },
  {
    id: 'pinIcon', name: 'PinIcon', category: 'chat',
    description: 'Adds a pin icon and a colored edge to pinned messages',
    settings: [],
  },
  {
    id: 'copyUserMention', name: 'CopyUserMention', category: 'tools',
    description: 'Adds "Copy mention" to the user right-click menu',
    settings: [],
  },
  {
    id: 'hideMessages', name: 'HideMessages', category: 'chat',
    description: 'Hide a message on your screen until ZERO restarts, from its right-click menu',
    note: 'Nothing is deleted and nobody else sees a difference.',
    settings: [],
  },
  {
    id: 'completeTimestamps', name: 'CompleteTimestamps', category: 'chat',
    description: 'Replaces the times in chat with your own format, with seconds or the full date',
    settings: [{ key: 'format', label: 'Format', type: 'select', default: 'seconds', options: [{ value: 'hm', label: '24-hour (14:03)' }, { value: 'seconds', label: 'With seconds (14:03:22)' }, { value: 'iso', label: 'Date and time (2026-11-29 14:03)' }, { value: 'full', label: 'Full date with seconds' }] }],
  },
  {
    id: 'fullVcPfp', name: 'FullVCPFP', category: 'voice',
    description: 'Makes avatars fill the whole tile in voice and video calls',
    settings: [],
  },
  {
    id: 'noRoleHeaders', name: 'NoRoleHeaders', category: 'appearance',
    description: 'Removes the role headers in the member list. We are all equal!',
    settings: [],
  },
  {
    id: 'declutter', name: 'Declutter', category: 'appearance',
    description: 'Cleans up Discord by hiding the shop, Nitro, quests and other buttons you never use',
    settings: [
      { key: 'shop', label: 'Hide Shop and Nitro', type: 'bool', default: true },
      { key: 'quests', label: 'Hide Quests', type: 'bool', default: true },
      { key: 'discovery', label: 'Hide "Add a server" and "Discover" in the server list', type: 'bool', default: false },
      { key: 'activeNow', label: 'Hide the "Active now" column on the friends page', type: 'bool', default: false },
    ],
  },
  {
    id: 'hideChatButtons', name: 'HideChatButtons', category: 'appearance',
    description: 'Choose which buttons the message box shows: gift, GIF, stickers, emoji, apps',
    settings: [
      { key: 'gift', label: 'Hide the gift button', type: 'bool', default: true },
      { key: 'gif', label: 'Hide the GIF button', type: 'bool', default: false },
      { key: 'sticker', label: 'Hide the sticker button', type: 'bool', default: true },
      { key: 'emoji', label: 'Hide the emoji button', type: 'bool', default: false },
      { key: 'apps', label: 'Hide the apps button', type: 'bool', default: true },
    ],
  },
  {
    id: 'snowfall', name: 'Snowfall', category: 'appearance',
    description: 'Let it snow on Discord',
    note: 'Light on the processor: it pauses while the window is hidden and stays off if your system asks for reduced motion.',
    settings: [{ key: 'amount', label: 'Snow', type: 'select', default: 'normal', options: [{ value: 'light', label: 'Light' }, { value: 'normal', label: 'Normal' }, { value: 'blizzard', label: 'Blizzard' }] }],
  },
  {
    id: 'betterNsfwTag', name: 'BetterNsfwTag', category: 'appearance',
    description: 'Adds a more noticeable NSFW tag to age-restricted channels',
    settings: [],
  },
  {
    id: 'fontLoader', name: 'FontLoader', category: 'appearance',
    description: 'Use any font installed on your computer for Discord\'s text and code',
    note: 'Type the font name as your system shows it (for example Inter, Nunito or JetBrains Mono). Leave empty to keep Discord\'s.',
    settings: [
      { key: 'font', label: 'Text font', type: 'text', default: '', max: 60, placeholder: 'Inter' },
      { key: 'code', label: 'Code font', type: 'text', default: '', max: 60, placeholder: 'JetBrains Mono' },
    ],
  },
  {
    id: 'serverCounter', name: 'ServerCounter', category: 'appearance',
    description: 'Shows how many friends are online and how many servers you are in, under the home button',
    settings: [
      { key: 'friends', label: 'Online friends', type: 'bool', default: true },
      { key: 'servers', label: 'Servers', type: 'bool', default: true },
    ],
  },
  {
    id: 'mediaPlaybackSpeed', name: 'MediaPlaybackSpeed', category: 'tools',
    description: 'Plays videos, voice messages and audio in chat at the speed you choose',
    settings: [{ key: 'speed', label: 'Speed', type: 'select', default: '1.25', options: [{ value: '0.75', label: '0.75×' }, { value: '1', label: '1×' }, { value: '1.25', label: '1.25×' }, { value: '1.5', label: '1.5×' }, { value: '2', label: '2×' }] }],
  },
  {
    id: 'keyboardSounds', name: 'KeyboardSounds', category: 'tools',
    description: 'Plays a soft key sound when you type in Discord',
    note: 'Only you hear it. The sounds are made on the fly, no files are downloaded.',
    settings: [
      { key: 'style', label: 'Sound', type: 'select', default: 'mechanical', options: [{ value: 'mechanical', label: 'Mechanical' }, { value: 'typewriter', label: 'Typewriter' }, { value: 'soft', label: 'Soft' }] },
      { key: 'volume', label: 'Volume', type: 'select', default: '40', options: [{ value: '20', label: 'Quiet' }, { value: '40', label: 'Normal' }, { value: '70', label: 'Loud' }] },
    ],
  },
  {
    id: 'keywordNotify', name: 'KeywordNotify', category: 'privacy',
    description: 'Tells you when a message contains one of your keywords, in any channel you can see',
    note: 'One word or phrase per line, or /regular expression/. Only while ZERO is running.',
    settings: [
      { key: 'keywords', label: 'Keywords', type: 'list', default: [], placeholder: 'giveaway' },
      { key: 'bots', label: 'Also from bots', type: 'bool', default: false },
      { key: 'desktop', label: 'Also as a desktop notification', type: 'bool', default: false },
    ],
  },
  {
    id: 'friendNotifications', name: 'FriendNotifications', category: 'privacy',
    description: 'Tells you when a friend comes online or goes offline',
    note: 'Leave the list empty to follow every friend.',
    settings: [
      { key: 'online', label: 'When a friend comes online', type: 'bool', default: true },
      { key: 'offline', label: 'When a friend goes offline', type: 'bool', default: false },
      { key: 'only', label: 'Only these friends (username or ID)', type: 'list', default: [], placeholder: 'username' },
      { key: 'desktop', label: 'Also as a desktop notification', type: 'bool', default: false },
    ],
  },
  {
    id: 'recentDmSwitcher', name: 'RecentDMSwitcher', category: 'tools',
    description: 'Ctrl+Tab goes back to the DM you used before, like switching apps (Ctrl+Shift+Tab the other way)',
    settings: [{ key: 'channels', label: 'Include server channels', type: 'bool', default: false }],
  },
];

export const BUILTIN_IDS = new Set(BUILTINS.map((b) => b.id));

function sanitizeValue(def: SettingDef, v: unknown): SettingValue {
  switch (def.type) {
    case 'bool': return typeof v === 'boolean' ? v : def.default;
    case 'text': return typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, '').slice(0, def.max) : def.default;
    case 'select': return typeof v === 'string' && def.options.some((o) => o.value === v) ? v : def.default;
    case 'list': return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.trim().slice(0, 128)).filter(Boolean).slice(0, 100) : def.default;
  }
}

export function sanitizeBuiltin(def: BuiltinDef, raw: any): BuiltinState {
  const settings: Record<string, SettingValue> = {};
  for (const s of def.settings) settings[s.key] = sanitizeValue(s, raw?.settings?.[s.key]);
  return { enabled: raw?.enabled === true, settings };
}

export function sanitizeBuiltins(raw: any): Record<string, BuiltinState> {
  return Object.fromEntries(BUILTINS.map((d) => [d.id, sanitizeBuiltin(d, raw?.[d.id])]));
}

/** Only the plugins that are on, with their settings: what the Discord page receives. */
export function activeBuiltins(all: Record<string, BuiltinState>, safeMode: boolean, os: Os = 'win32'): Record<string, Record<string, SettingValue>> {
  if (safeMode) return {};
  return Object.fromEntries(Object.entries(all).filter(([id, s]) => s.enabled && supportOn(id, os).level !== 'unsupported').map(([id, s]) => [id, s.settings]));
}

/** Rich presence built from CustomRPC settings (null when it would be invalid). */
export function customActivity(s: Record<string, SettingValue>, startedAt: number): Record<string, unknown> | null {
  const name = String(s.name ?? '').trim();
  if (!name) return null;
  const a: Record<string, unknown> = { name, type: Number(s.type ?? 0) || 0, flags: 1 };
  const appId = String(s.appId ?? '').trim();
  if (/^\d{17,20}$/.test(appId)) a.application_id = appId;
  const details = String(s.details ?? '').trim(); if (details) a.details = details;
  const state = String(s.state ?? '').trim(); if (state) a.state = state;
  const img = String(s.largeImage ?? '').trim();
  if (img && a.application_id && /^[\w-]{1,128}$/.test(img)) a.assets = { large_image: img };
  if (s.elapsed) a.timestamps = { start: startedAt };
  return a;
}

/**
 * Process name matching for GameDetection: Discord's list gives "folder/game.exe" (Windows) or "folder/game"
 * (Linux); the system gives the program's file name. Generic names would match unrelated programs.
 */
const GENERIC_LINUX = new Set(['java', 'python', 'python3', 'bash', 'sh', 'wine', 'wine64', 'wine-preloader', 'wine64-preloader', 'wineserver', 'steam', 'steamwebhelper', 'electron', 'node', 'zero', 'game', 'launcher', 'start.sh', 'run.sh', 'mono', 'love', 'godot']);
const GENERIC = new Set(['launcher.exe', 'game.exe', 'client.exe', 'start.exe', 'setup.exe', 'update.exe', 'updater.exe', 'app.exe', 'main.exe', 'play.exe', 'run.exe', 'bootstrap.exe', 'unitycrashhandler64.exe', 'crashreporter.exe', 'java.exe', 'javaw.exe', 'python.exe', 'node.exe', 'electron.exe', 'chrome.exe', 'discord.exe', 'zero.exe', 'steam.exe', 'explorer.exe']);

export interface Detectable { id: string; name: string; exes: string[] }

export function buildDetectableIndex(list: unknown, oses: readonly string[] = ['win32']): Map<string, Detectable> {
  const idx = new Map<string, Detectable>();
  if (!Array.isArray(list)) return idx;
  for (const app of list) {
    if (!app || typeof app.id !== 'string' || typeof app.name !== 'string' || !Array.isArray(app.executables)) continue;
    const exes: string[] = [];
    for (const e of app.executables) {
      if (!e || !oses.includes(e.os) || typeof e.name !== 'string' || e.is_launcher === true) continue;
      const base = e.name.toLowerCase().replace(/\\/g, '/').split('/').pop()!;
      if (base.startsWith('>') || base.length < 3) continue;
      if (e.os === 'win32' ? !base.endsWith('.exe') || GENERIC.has(base) : GENERIC_LINUX.has(base) || GENERIC.has(base)) continue;
      if (!exes.includes(base)) exes.push(base);
    }
    const d = { id: app.id, name: app.name, exes };
    for (const x of exes) if (!idx.has(x)) idx.set(x, d);
  }
  return idx;
}

export function matchGame(processNames: string[], idx: Map<string, Detectable>, ignored: string[]): Detectable | null {
  const skip = new Set(ignored.map((n) => n.toLowerCase()));
  for (const p of processNames) {
    const d = idx.get(p.toLowerCase());
    if (d && !skip.has(d.name.toLowerCase())) return d;
  }
  return null;
}

/** "Image Name","PID",... rows from `tasklist /fo csv /nh` → image names. */
export function parseTasklist(csv: string): string[] {
  const names = new Set<string>();
  for (const line of csv.split(/\r?\n/)) {
    const m = /^"([^"]+)"/.exec(line);
    if (m) names.add(m[1]!);
  }
  return [...names];
}
