/**
 * Where a channel's connection stands: green while connected, amber while
 * the runtime reconnects by itself, red when it needs the owner, grey when
 * there is nothing to connect.
 */
export type ChannelState =
  "connected" | "reconnecting" | "disconnected" | "off";

export type ChannelStatusView = {
  state: ChannelState;
  /** The pill's word; defaults to the state's own. */
  label?: string;
  /** What follows the pill: a name, a count or why it is down. */
  detail?: string;
};

const labels: Record<ChannelState, string> = {
  connected: "Connected",
  reconnecting: "Reconnecting",
  disconnected: "Disconnected",
  off: "Not configured",
};

/** A coloured pill with a dot and the state, then the detail in quiet text. */
export function ChannelStatus({ state, label, detail }: ChannelStatusView) {
  return (
    <span className="channel-status" data-state={state}>
      <span className="channel-status-pill">
        <span className="channel-status-dot" aria-hidden="true" />
        {label ?? labels[state]}
      </span>
      {detail && <span className="channel-status-detail">{detail}</span>}
    </span>
  );
}
