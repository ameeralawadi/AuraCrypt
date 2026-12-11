import type { CSSProperties } from "react";
export type IconName =
  | "dashboard"
  | "shield"
  | "lock"
  | "unlock"
  | "folder"
  | "files"
  | "names"
  | "shred"
  | "sparkles"
  | "message"
  | "activity"
  | "settings"
  | "plus"
  | "arrow"
  | "check"
  | "close"
  | "search"
  | "upload"
  | "download"
  | "more"
  | "refresh"
  | "sun"
  | "moon"
  | "monitor"
  | "chevron"
  | "copy"
  | "send"
  | "help"
  | "alert"
  | "cloud"
  | "key"
  | "external"
  | "file"
  | "minimize"
  | "maximize"
  | "spinner";
const paths: Record<IconName, React.ReactNode> = {
  dashboard: <path d="M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z" />,
  shield: <path d="M12 3l7 3v6c0 4.5-3 7.6-7 9-4-1.4-7-4.5-7-9V6z" />,
  lock: <path d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3" />,
  unlock: (
    <>
      <rect x="5" y="10" width="14" height="11" rx="3" />
      <path d="M8 10V7a4 4 0 0 1 7.5-2m-3.5 10v2" />
    </>
  ),
  folder: (
    <path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7h18" />
  ),
  files: (
    <>
      <rect x="7" y="7" width="13" height="14" rx="2" />
      <path d="M16 7V3H5a2 2 0 0 0-2 2v12h4m5-5h5m-5 4h5" />
    </>
  ),
  names: (
    <>
      <path d="M4 5h16M8 5v14m-4 0h8m3-6h6m-6 4h4" />
    </>
  ),
  shred: <path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13" />,
  sparkles: (
    <>
      <path d="m12 2 2.4 6.6L21 11l-6.6 2.4L12 20l-2.4-6.6L3 11l6.6-2.4zM20 3v4m-2-2h4M4 18v4m-2-2h4" />
    </>
  ),
  message: <path d="M5 5h14v10H10l-4 4v-4H5z" />,
  activity: <path d="M4 12h4l2-6 4 12 2-6h4" />,
  settings: <path d="M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4" />,
  plus: <path d="M12 5v14M5 12h14" />,
  arrow: <path d="M5 12h14m-5-5 5 5-5 5" />,
  check: <path d="m5 12 4 4L19 6" />,
  close: <path d="m6 6 12 12M6 18 18 6" />,
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 5 5" />
    </>
  ),
  upload: (
    <>
      <path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5" />
    </>
  ),
  download: (
    <>
      <path d="M12 3v13m-5-5 5 5 5-5M4 16v5h16v-5" />
    </>
  ),
  more: (
    <>
      <circle cx="12" cy="4" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="12" cy="20" r="1" />
    </>
  ),
  refresh: <path d="M20 8a8 8 0 1 0 0 8M20 3v5h-5" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
    </>
  ),
  moon: <path d="M20 15a9 9 0 0 1-11-11 9 9 0 1 0 11 11Z" />,
  monitor: (
    <>
      <rect x="3" y="3" width="18" height="13" rx="2" />
      <path d="M8 21h8m-4-5v5" />
    </>
  ),
  chevron: <path d="m9 5 7 7-7 7" />,
  copy: (
    <>
      <rect x="8" y="8" width="12" height="13" rx="2" />
      <path d="M15 8V3H3v12h5" />
    </>
  ),
  send: <path d="m3 3 18 8-8 3-3 7-7-18Zm0 0 10 11" />,
  help: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 8.5a2.5 2.5 0 0 1 5 0c0 2-2.5 2-2.5 4m0 3v.2" />
    </>
  ),
  cloud: <path d="M7 19h10.5a4 4 0 0 0 .4-7.98A6 6 0 0 0 6.3 10.1 4.5 4.5 0 0 0 7 19z" />,
  alert: (
    <>
      <path d="m12 3 10 18H2L12 3Z" />
      <path d="M12 9v5m0 3v.2" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="9" r="5" />
      <path d="m12 13 8 8m-4-4 3-3m-6 0 3-3" />
    </>
  ),
  external: (
    <>
      <path d="M14 3h7v7m0-7L10 14M10 3H3v18h18v-7" />
    </>
  ),
  file: (
    <>
      <path d="M14 2H5v20h14V7l-5-5Zm0 0v6h5M8 13h8m-8 4h6" />
    </>
  ),
  minimize: <path d="M5 12h14" />,
  maximize: <rect x="5" y="5" width="14" height="14" rx="1" />,
  spinner: <path d="M12 3a9 9 0 1 0 9 9" />,
};
export function Icon({
  name,
  size = 20,
  className = "",
  style,
}: {
  name: IconName;
  size?: number;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      className={className}
      style={style}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}
