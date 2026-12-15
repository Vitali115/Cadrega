import { expect, it, vi } from "vitest";
import { physicalInterface, systemNet } from "./direct-address";

it("recognizes physical Ethernet and Wi-Fi names on Linux and retains the macOS rule", () => {
  for (const name of ["eth0", "eth12", "enp0s3", "enp5s0f1", "ens192", "eno1", "enxaabbccddeeff", "wlan0", "wlp3s0", "wls1", "enp0s20f0u2", "wlxaabbccddeeff", "end0", "enP2p3s0", "enP2p3s0f1", "enX12"]) {
    expect(physicalInterface(name, "linux"), name).toBe(true);
    expect(physicalInterface(name, "darwin"), name).toBe(false);
  }
  for (const name of ["lo", "docker0", "br-123", "veth0", "virbr0", "tailscale0", "wg0", "tun1", "utun1", "awdl0", "llw0", "bridge0", "eth0.5", "eth0@if2", "enp", "enx123", "wlx", "wlx12g3", "end", "end0.5", "enP2p3", "enXfoo", "en1234"])
    expect(physicalInterface(name, "linux"), name).toBe(false);
  expect(physicalInterface("en123", "darwin")).toBe(true);
});

const execFile = vi.hoisted(() => vi.fn());
vi.mock("../../shared/src/processes", () => ({ own: () => ({ execFile }) }));

it("reads both Linux gateway tables and the actual outgoing interface from iproute2", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  try {
    Object.defineProperty(process, "platform", { value: "linux" });
    execFile.mockImplementation((file, args, options, done) => {
      expect(file).toBe("/sbin/ip");
      expect(args.slice(0, 3)).toEqual(["-j", expect.stringMatching(/^-[46]$/), "route"]);
      expect(options.timeout).toBeGreaterThan(0);
      const rows = args[3] === "show" ? [{ gateway: args[1] === "-4" ? "192.168.1.1" : "fe80::1" }] : [{ dev: "wlp2s0" }];
      done(null, JSON.stringify(rows));
    });
    expect(await systemNet.gateways()).toEqual(["192.168.1.1", "fe80::1"]);
    expect(await systemNet.routeTo({ address: "192.168.1.9", family: 4 })).toBe("wlp2s0");
    execFile.mockImplementationOnce((_file, _args, _options, done) => done(new Error("ENOENT"), ""));
    expect(await systemNet.routeTo({ address: "192.168.1.9", family: 4 })).toBeUndefined();
  } finally { Object.defineProperty(process, "platform", platform); }
});
