import { Icon } from "./Icons";
import { desktop } from "./workspace";
export function Titlebar() {
  return (
    <div className="titlebar">
      {/* Drag area only: the sidebar brand sits right below, so no repeated title. */}
      <div className="titlebar-drag" />
      <div className="window-actions">
        <button
          aria-label="Minimize window"
          onClick={() => desktop?.send("window-minimize")}
        >
          <Icon name="minimize" size={15} />
        </button>
        <button
          aria-label="Maximize window"
          onClick={() => desktop?.send("window-maximize")}
        >
          <Icon name="maximize" size={13} />
        </button>
        <button
          className="window-close"
          aria-label="Close to tray"
          onClick={() => desktop?.send("window-close")}
        >
          <Icon name="close" size={16} />
        </button>
      </div>
    </div>
  );
}
