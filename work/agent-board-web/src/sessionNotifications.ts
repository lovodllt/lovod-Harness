import { useEffect, useRef } from "react";
import { Capacitor, registerPlugin } from "@capacitor/core";
import {
  createNoticeTracker, defaultNoticePreferences, noticePreferences, type NoticeEvent, type NoticePreferences,
} from "../../agent-board-desktop/sessionNotices.mjs";
import { ANDROID } from "./boardTransport";
import type { Task } from "./types";

export type NotificationStatus = {
  available: boolean;
  preferences?: NoticePreferences;
  permissionBlocked?: boolean;
};

declare global {
  interface Window {
    lookoutNotices?: {
      read(): Promise<NotificationStatus>;
      save(value: NoticePreferences): Promise<NotificationStatus>;
      onOpen(listener: (taskId: string) => void): () => void;
    };
  }
}

const nativeNotices = registerPlugin<{
  status(): Promise<{ granted: boolean }>;
  request(): Promise<{ granted: boolean }>;
  show(event: NoticeEvent): Promise<void>;
}>("LookoutNotifications");
const preferenceKey = "lookout-notification-preferences";
const androidNotices = ANDROID && Capacitor.isPluginAvailable("LookoutNotifications");

export async function readNotifications(): Promise<NotificationStatus> {
  if (window.lookoutNotices) return window.lookoutNotices.read();
  if (!androidNotices) return { available: false };
  let preferences = defaultNoticePreferences;
  try { preferences = noticePreferences(JSON.parse(localStorage.getItem(preferenceKey) ?? "null")); }
  catch { /* Recover with defaults if storage is unreadable. */ }
  return { available: true, preferences, permissionBlocked: preferences.enabled && !(await nativeNotices.status()).granted };
}

export async function saveNotifications(preferences: NoticePreferences, requestPermission: boolean): Promise<NotificationStatus> {
  if (window.lookoutNotices) return window.lookoutNotices.save(preferences);
  if (!androidNotices) throw new Error("当前客户端不支持系统通知。");
  if (requestPermission && !(await nativeNotices.request()).granted) {
    throw new Error("请在安卓系统设置中允许 LOVOD-Lookout 发送通知。");
  }
  localStorage.setItem(preferenceKey, JSON.stringify(preferences));
  return { available: true, preferences, permissionBlocked: preferences.enabled && !(await nativeNotices.status()).granted };
}

export function useAndroidNotices(tasks: Task[] | undefined, status: NotificationStatus | undefined) {
  const tracker = useRef<ReturnType<typeof createNoticeTracker> | null>(null);
  useEffect(() => {
    const preferences = status?.preferences;
    if (!androidNotices || !preferences?.enabled || status?.permissionBlocked) {
      tracker.current = null;
      return;
    }
    if (!tasks || document.visibilityState === "hidden") return;
    tracker.current ??= createNoticeTracker();
    for (const event of tracker.current(tasks)) {
      if (preferences[event.kind]) void nativeNotices.show(event).catch(() => {});
    }
  }, [tasks, status]);
}
