/**
 * Plugin modes: a ready-made set of built-in plugins for one way of using Discord. Applying a mode only turns
 * plugins on or off (their settings are kept), and only plugins that work on this system.
 */
import { BUILTIN_IDS, supportOn, type BuiltinState, type Os } from './builtins';

export interface PluginMode { id: string; name: string; icon: string; description: string; plugins: string[] }

export const PLUGIN_MODES: PluginMode[] = [
  {
    id: 'basic', name: 'Basic', icon: '✨', description: 'Small everyday improvements anyone will like, nothing that changes how Discord looks.',
    plugins: ['clearUrls', 'noTrack', 'characterCounter', 'quickReply', 'messageClickActions', 'replyTimestamp', 'typingIndicator', 'imageZoom', 'betterUploadButton', 'readAllNotificationsButton', 'callTimer', 'platformIndicators', 'normalizeMessageLinks', 'noF1'],
  },
  {
    id: 'gamer', name: 'Gamer', icon: '🎮', description: 'Your games detected, Do Not Disturb while playing, voice tools and an overlay that stays out of the way.',
    plugins: ['gameDetection', 'gameActivityToggle', 'autoDndWhilePlaying', 'callTimer', 'voiceOverlay', 'connectionDoctor', 'micStudio', 'smartAudioFocus', 'voiceChatDoubleClick', 'userVoiceShow', 'onePingPerDm', 'notificationVolume', 'fullVcPfp', 'noF1'],
  },
  {
    id: 'streamer', name: 'Streamer', icon: '🎥', description: 'Ready to go live: stream setups, Streamer Mode on its own, private details hidden and calmer sounds.',
    plugins: ['streamPresets', 'streamerModeOnStream', 'privacyMode', 'voiceOverlay', 'callTimer', 'smartAudioFocus', 'notificationVolume', 'blurNsfw', 'anonymiseFileNames', 'noMaskedUrlPaste', 'gameDetection'],
  },
  {
    id: 'social', name: 'Social', icon: '💬', description: 'For busy chats and communities: who is who, quick replies, pinned DMs and alerts for what matters to you.',
    plugins: ['quickReply', 'quickMention', 'messageClickActions', 'replyTimestamp', 'typingIndicator', 'showMeYourName', 'roleColorEverywhere', 'mentionAvatars', 'userMessagesPronouns', 'messageLinkEmbeds', 'pinDms', 'relationshipNotifier', 'sendTimestamps', 'toneIndicators', 'unitConverter', 'keywordNotify', 'friendNotifications', 'pinIcon', 'recentDmSwitcher'],
  },
  {
    id: 'privacy', name: 'Privacy', icon: '🛡️', description: 'Less tracking and fewer traces: no analytics, clean links, neutral file names, no typing indicator.',
    plugins: ['noTrack', 'clearUrls', 'anonymiseFileNames', 'privacyMode', 'silentTyping', 'noMaskedUrlPaste', 'blurNsfw', 'replaceGoogleSearch', 'normalizeMessageLinks'],
  },
  {
    id: 'moderator', name: 'Moderator', icon: '🔨', description: 'See permissions, timeouts, owners and deleted messages, and copy IDs and links in one click.',
    plugins: ['permissionsViewer', 'showTimeoutDuration', 'forceOwnerCrown', 'serverInfo', 'viewRaw', 'messageLogger', 'copyUserUrls', 'copyUserMention', 'memberCount', 'mutualGroupDms', 'betterNsfwTag', 'viewIcons', 'showConnections'],
  },
  {
    id: 'developer', name: 'Developer', icon: '🧑‍💻', description: 'Code blocks pasted cleanly, raw messages, base64 and color codes decoded, emojis copied as markdown.',
    plugins: ['viewRaw', 'unindent', 'copyFileContents', 'fixCodeblockGap', 'decodeBase64', 'messageColors', 'copyEmojiMarkdown', 'themeAttributes', 'copyUserUrls', 'sendTimestamps', 'normalizeMessageLinks'],
  },
  {
    id: 'focus', name: 'Focus', icon: '🧘', description: 'A quieter Discord: no shop or Nitro ads, fewer buttons, no typing animation, one ping per DM.',
    plugins: ['declutter', 'hideChatButtons', 'noTypingAnimation', 'noBlockedMessages', 'onePingPerDm', 'notificationProfiles', 'readAllNotificationsButton', 'noRoleHeaders'],
  },
  {
    id: 'fun', name: 'Fun', icon: '🎉', description: 'A cat that follows you, snow, keyboard sounds, colorful names and always-animated avatars.',
    plugins: ['oneko', 'snowfall', 'keyboardSounds', 'ircColors', 'alwaysAnimate', 'secretRingToneEnabler', 'spotifyShareCommands'],
  },
];

/** The plugins of a mode that exist and work on this system. */
export function modePlugins(mode: PluginMode, os: Os): string[] {
  return mode.plugins.filter((id) => BUILTIN_IDS.has(id) && supportOn(id, os).level !== 'unsupported');
}

/**
 * Which plugins are on after a set is applied. 'add' turns the set on and leaves the rest as it is; 'only' also
 * turns every other plugin off. Unknown and unsupported ids are ignored. Settings are never touched.
 */
export function applyPluginSet(all: Record<string, BuiltinState>, ids: unknown, how: 'add' | 'only', os: Os): Record<string, BuiltinState> {
  const want = new Set((Array.isArray(ids) ? ids : []).filter((id): id is string => typeof id === 'string' && BUILTIN_IDS.has(id) && supportOn(id, os).level !== 'unsupported'));
  const out: Record<string, BuiltinState> = {};
  for (const [id, st] of Object.entries(all)) {
    const enabled = want.has(id) ? true : how === 'only' ? false : st.enabled;
    out[id] = enabled === st.enabled ? st : { ...st, enabled };
  }
  return out;
}

/** Shown first in the plugin list: what most people turn on first (most used in Vencord/Equicord, plus ZERO's own favorites). */
export const POPULAR_PLUGINS = [
  'messageLogger', 'gameDetection', 'clearUrls', 'callTimer', 'platformIndicators', 'typingIndicator', 'showMeYourName', 'noTrack',
  'fixImagesQuality', 'viewIcons', 'imageZoom', 'pinDms', 'voiceChatDoubleClick', 'userVoiceShow', 'sendTimestamps', 'silentTyping',
];
/** Handy tools that are easy to miss. */
export const USEFUL_PLUGINS = [
  'messageReminder', 'smartBookmarks', 'quickNotes', 'inlineTranslator', 'connectionDoctor', 'micStudio', 'privacyMode', 'streamPresets',
  'clipboardManager', 'downloadManager', 'viewRaw', 'copyFileContents', 'permissionsViewer', 'readAllNotificationsButton', 'reverseImageSearch', 'unitConverter',
];
