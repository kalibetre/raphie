/**
 * The address to open, when it is safe to follow: an app's own scheme (such
 * as `t3-thread://`) or the web, never one that runs script or reads data.
 */
export function appHref(url: string | undefined) {
  if (!url || !/^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(url)) return undefined;
  return /^(javascript|data|vbscript|file|blob):/i.test(url) ? undefined : url;
}

/** Whether `url` opens on the web, in a new tab, rather than in an app. */
export const onTheWeb = (url: string) => /^https?:\/\//i.test(url);
