export const settingsTabs = [
  { id: 'general', label: 'General', description: 'Shortcuts, microphone, overlay and recording preferences.' },
  { id: 'transcription', label: 'Transcription', description: 'Choose how your meetings become text.' },
  { id: 'ai', label: 'AI & Notes', description: 'Choose a provider and model for meeting insights.' },
  { id: 'notifications', label: 'Notifications', description: 'Demo data - In-app notification previews.' },
  { id: 'storage', label: 'Storage & Privacy', description: 'Manage saved data, retention and protection.' }
] as const
export type SettingsTab = typeof settingsTabs[number]['id']
export function openSettings(tab: SettingsTab): void {
  window.dispatchEvent(new CustomEvent('vinxa:settings', { detail: tab }))
}
