import { Socket } from "node:net";

/**
 * Node's fetch sets the type of service before every request, unguarded (undici's writeH1, still so
 * in the Node of Electron 44). On macOS that throws EINVAL on a socket the server has just reset,
 * outside any promise, so one server dropping a connection at the wrong moment would take the whole
 * core with it. The request then fails by itself, with the ECONNRESET its caller handles.
 */
const socket = Socket.prototype as unknown as { setTypeOfService?: (tos: number) => unknown };
const setTypeOfService = socket.setTypeOfService;
if (typeof setTypeOfService === "function") {
  socket.setTypeOfService = function (this: Socket, tos: number) {
    try {
      return setTypeOfService.call(this, tos);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EINVAL") throw error;
      return this;
    }
  };
}
