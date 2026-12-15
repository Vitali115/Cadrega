import { icons, line } from "../icons";
import { permissionGlyphs } from "../PermissionIcon";

const glyphs: Record<string, string> = {
  phone: line('<path d="M7.95 3.5H5.4Q3.25 3.5 3.55 5.8C4.55 13.45 10.55 19.45 18.2 20.45Q20.5 20.75 20.5 18.6V16.05L15.95 14.15 14.05 16.2Q10 14 7.8 9.95L9.85 8.05Z"/>'),
  "phone-down": line('<path d="M2.95 12.25C6.35 6.9 17.65 6.9 21.05 12.25Q21.85 13.45 20.85 14.4L19.1 16.05 15.1 13.95V11.8Q12 10.95 8.9 11.8V13.95L4.9 16.05 3.15 14.4Q2.15 13.45 2.95 12.25Z"/>'),
  mic: icons.mic,
  "mic-off": icons.micOff,
  speaker: icons.speaker,
  "speaker-off": icons.speakerOff,
  chat: line('<path d="M4.1 3.9H19.9Q21.2 3.9 21.2 5.2V16.9Q21.2 18.2 19.9 18.2H11.85L7 20.95V18.2H4.1Q2.8 18.2 2.8 16.9V5.2Q2.8 3.9 4.1 3.9Z"/>'),
  x: icons.close,
  check: icons.check,
  "check-circle": icons.checkCircle,
  "x-circle": icons.planFailed,
  alert: line('<path d="M11.25 3.95Q12 2.65 12.75 3.95L21.2 18.9Q21.9 20.15 20.5 20.15H3.5Q2.1 20.15 2.8 18.9ZM12 9.45V13.6"/><circle cx="12" cy="16.75" r="1" fill="currentColor" stroke="none"/>'),
  bolt: icons.bolt,
  "bolt-off": line('<path d="M9.75 7.25 13.45 2.65 13 9.65H19.35L15.35 14.85M13.55 17.15 10.35 21.35 10.9 14.1H4.75L8.05 9.8M3.55 3.55 20.45 20.45"/>'),
  card: line('<rect x="2.8" y="5.65" width="18.4" height="12.7" rx="1.3"/><path d="M3 10H21M6.4 14.3H10.35"/>'),
  key: line('<path d="M10.4 10.35A5.55 5.55 0 1 1 14.05 14.05L11.8 16.3H9V18.95H6.4V21.1H3V17.75Z"/><circle cx="16.85" cy="7.5" r="1.12" fill="currentColor" stroke="none"/>'),
  download: line('<circle cx="12" cy="12" r="8.95"/><path d="M12 7.35V16.35M8.65 13 12 16.35 15.35 13"/>'),
  question: line('<circle cx="12" cy="12" r="8.95"/><path d="M9.35 9.25C9.85 5.65 14.95 6 14.95 9.35 14.95 11.45 12 11.8 12 13.5"/><circle cx="12" cy="16.5" r="1.05" fill="currentColor" stroke="none"/>'),
  coins: line('<path d="M3.05 6.1a5.9 2.5 0 1 0 11.8 0 5.9 2.5 0 1 0-11.8 0ZM3.05 6.15V15Q3.1 17 8 17.5M3.05 10.7Q3.1 12.65 8 13.25M14.85 6.1V8.85M10.6 13.75a5.2 2.3 0 1 0 10.4 0 5.2 2.3 0 1 0-10.4 0ZM10.6 13.75V18.05a5.2 2.3 0 1 0 10.4 0V13.75"/>'),
  stop: icons.stop,
  open: line('<path d="M10.15 4.7H4.9Q3.6 4.7 3.6 6V19.05Q3.6 20.35 4.9 20.35H18Q19.3 20.35 19.3 19.05V13.8M12.8 3.65H20.35V11.2M20.1 3.95 10.2 13.85"/>'),
  refresh: icons.modelReset,
  "chevron-left": icons.left,
  "chevron-right": icons.chevronRight,
  sparkle: line('<path d="M9.3 3.05Q10.6 9.35 16.05 10.2 10.55 11.25 9.3 17.25 8.25 11.3 2.65 10.2 8.25 9.2 9.3 3.05ZM18.15 13.75Q18.7 16.5 21.35 17.35 18.7 18 18.15 20.9 17.45 18 14.95 17.35 17.55 16.5 18.15 13.75Z"/>'),
  gauge: icons.gauge,
  clock: line('<circle cx="12" cy="12" r="8.55"/><path d="M12 6.95V12L15.35 15.15"/>', 1.95, 'square'),
  arrow: icons.forward,
  swap: icons.swap,
  wifi: icons.wifi,
  "wifi-off": line('<path d="M2.75 8.45 5.9 6.7M9.3 5.35Q15.65 4.1 21.25 8.45M5.85 12Q7.5 10.7 10 10M14.4 10Q16.45 10.65 18.15 12M9 15.4Q12 13.3 15 15.4M3.55 3.55 20.45 20.45"/><circle cx="12" cy="18.7" r="1.12" fill="currentColor" stroke="none"/>'),
  cloud: icons.cloud,
  "cloud-off": line('<path d="M14.65 18.45H7.15A4.55 4.55 0 0 1 6.3 9.45M9.45 5.35A5.95 5.95 0 0 1 17.8 9.7A4.4 4.4 0 0 1 20.1 17.1M3.55 3.55 20.45 20.45"/>'),
  plug: line('<path d="M8.95 3V7.55M15.05 3V7.55M6.45 7.75H17.55V11.55A5.55 5.55 0 0 1 6.45 11.55ZM12 17.25V21"/>'),
  "plug-off": line('<path d="M8.95 3V5.5M15.05 3V7.55M11.5 7.75H17.55V11.55Q17.55 13.1 16.9 13.95M15.55 15.8A5.55 5.55 0 0 1 6.45 11.55V7.75H7.55M12 17.25V21M3.55 3.55 20.45 20.45"/>'),
  tree: line('<path d="M12 3.25V13.85M5 13.85V8.6H19V13.85"/><rect x="2.825" y="13.85" width="4.35" height="5.65" rx="0.7"/><rect x="9.825" y="13.85" width="4.35" height="5.65" rx="0.7"/><rect x="16.825" y="13.85" width="4.35" height="5.65" rx="0.7"/>'),
  fork: line('<circle cx="6.2" cy="5.75" r="2.1"/><circle cx="17.8" cy="5.75" r="2.1"/><circle cx="12" cy="18.3" r="2.1"/><path d="M6.2 7.95V9.8Q6.2 12 8.4 12H15.6Q17.8 12 17.8 9.8V7.95M12 12V16.05"/>'),
  hand: permissionGlyphs.ask,
  copy: icons.copy,
  save: line('<path d="M3.8 3.65H16.1L20.2 7.75V20.35H3.8ZM8 3.85V9.15H15.55V3.85M8 20.15V14.5H16V20.15"/>'),
  shield: icons.shield,
  undo: icons.cxUndo,
  bookmark: icons.cxBookmark,
};

export function iconNames() {
  return Object.keys(glyphs);
}

export function IslandIcon({ name, size = 18, className = "" }: { name: string; size?: number; className?: string }) {
  return (
    <svg
      className={`isl-icon ${className}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: glyphs[name] ?? glyphs.sparkle }}
    />
  );
}
