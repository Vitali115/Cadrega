import { startRelayAgent, type RelayAgent, type RelayAgentOptions } from "./relay-agent";
import { roomAt, withRoom, type Room } from "./room";

/**
 * For the tests: a room and its agent as the `host` command runs them (main.ts), through the one
 * wrapper (room.ts, `withRoom`): the lock first, the room made under it, the agent given the
 * token; `close` stops the agent, waits for its sockets to close, and only then is the lock let go.
 */
export async function hostRoom(dir: string, relay: string, options: RelayAgentOptions): Promise<{ room: Room; agent: RelayAgent; ready: Promise<void>; close(): Promise<void> }> {
  let stop!: () => void;
  const stopped = new Promise<void>((resolve) => (stop = resolve));
  let started!: (value: { room: Room; agent: RelayAgent }) => void;
  const running = new Promise<{ room: Room; agent: RelayAgent }>((resolve) => (started = resolve));
  const done = withRoom(dir, async (token) => {
    const room = await roomAt(token, relay);
    const agent = startRelayAgent(token, options);
    started({ room, agent });
    await stopped;
    await agent.close();
  });
  const { room, agent } = await Promise.race([running, done.then(() => Promise.reject(new Error("The host ended before it started")))]);
  let closing: Promise<void> | undefined;
  return {
    room,
    agent,
    ready: agent.ready,
    close: () => (closing ??= (stop(), done)),
  };
}

/** For the tests: a room made under its lock, as the host makes it the first time. */
export const makeRoom = (dir: string, relay: string) => withRoom(dir, (token) => roomAt(token, relay));
