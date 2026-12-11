import { Bell, Bot, Building2, ClipboardList, Cpu, FlaskConical, Folder, KeyRound, ScrollText, ListChecks, LockKeyhole, Mail, Map as MapIcon, MessageCircle, Plug, Shield, ShieldCheck, Smartphone, User as UserIcon, Users, type LucideIcon } from 'lucide-react';
import type { SettingsSection } from '../lib/settings-sections';

/** Each settings section's line icon (spec 2026-09-23 app chrome §2), for the settings sidebar and the rail. */
export const SETTINGS_ICONS: Record<SettingsSection, LucideIcon> = {
  profile: UserIcon,
  city: MapIcon,
  'account-security': LockKeyhole,
  integrations: Plug,
  'api-tokens': KeyRound,
  devices: Smartphone,
  notifications: Bell,
  whatsapp: MessageCircle,
  'chat-grants': ShieldCheck,
  ai: Bot,
  organizations: Building2,
  hardware: Cpu,
  users: Users,
  waitlist: ClipboardList,
  contacts: Mail,
  roles: Shield,
  permissions: ListChecks,
  uploads: Folder,
  security: ScrollText,
  'feature-flags': FlaskConical,
};
