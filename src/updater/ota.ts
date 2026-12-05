import { Capacitor } from '@capacitor/core';
import { CapacitorUpdater } from '@capgo/capacitor-updater';
import type { AppSettings } from '../types';

export const APP_VERSION: string =
  (import.meta.env.VITE_APP_VERSION as string | undefined) || '1.0.0';

export interface UpdateCheckResult {
  status: 'up-to-date' | 'updated' | 'unavailable' | 'error';
  version?: string;
  message: string;
}

/**
 * Must be called once on startup so CapacitorUpdater marks the current bundle healthy.
 */
export async function initOtaUpdater(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await CapacitorUpdater.notifyAppReady();
  } catch {
    // Ignore when running outside native Capacitor shell
  }
}

/**
 * Checks GitHub Releases (`latest`) for a newer `bundle.zip` and silently applies it
 * via @capgo/capacitor-updater without reinstalling the APK.
 */
export async function checkAndApplyOtaUpdate(
  settings: AppSettings
): Promise<UpdateCheckResult> {
  if (!Capacitor.isNativePlatform()) {
    return {
      status: 'unavailable',
      message: `v${APP_VERSION} (web)`,
    };
  }

  const repo = settings.otaRepo.trim();
  if (!repo) {
    return { status: 'unavailable', message: 'No update repo configured' };
  }

  try {
    const res = await fetch(
      `https://api.github.com/repos/${repo}/releases/latest`,
      { headers: { Accept: 'application/vnd.github+json' } }
    );

    if (!res.ok) {
      return { status: 'error', message: `Release check HTTP ${res.status}` };
    }

    const release = (await res.json()) as {
      tag_name?: string;
      assets?: Array<{
        name: string;
        browser_download_url: string;
        digest?: string;
      }>;
    };

    const latestVersion = (release.tag_name || '').replace(/^v/, '');
    const bundleAsset = release.assets?.find((a) => a.name === 'bundle.zip');
    if (!latestVersion || !bundleAsset) {
      return { status: 'up-to-date', message: `v${APP_VERSION}` };
    }

    const current = await CapacitorUpdater.current();
    const installedVersion =
      current.bundle.version && current.bundle.version !== 'builtin'
        ? current.bundle.version
        : APP_VERSION;

    if (installedVersion === latestVersion) {
      return {
        status: 'up-to-date',
        version: installedVersion,
        message: `Up to date (v${installedVersion})`,
      };
    }

    const checksum = (bundleAsset.digest || '').replace(/^sha256:/i, '').trim();
    if (!checksum) {
      return { status: 'error', message: 'Missing bundle SHA-256 checksum' };
    }

    const bundle = await CapacitorUpdater.download({
      url: bundleAsset.browser_download_url,
      version: latestVersion,
      checksum,
    });
    await CapacitorUpdater.set(bundle);

    return {
      status: 'updated',
      version: latestVersion,
      message: `Updated to v${latestVersion}`,
    };
  } catch (err) {
    return {
      status: 'error',
      message: err instanceof Error ? err.message : 'Update check failed',
    };
  }
}
