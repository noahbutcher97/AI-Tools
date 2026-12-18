const bridge = new URL("../../../MCP-Servers/bridges/relay/", import.meta.url);
const callers = (...names) => names.map(name => new URL(name + ".mjs", bridge).href);
const publicFaces = callers("cli", "server");
const fixture = new URL("./local-inventory-install.mjs", import.meta.url).href;
const deliveryFixture = new URL("./local-delivery-install.mjs", import.meta.url).href;
const deliveryCallers = [...publicFaces, ...callers("addressed-send", "addressed-effect")];
const inventoryCallers = [...publicFaces, ...callers("resolve-address", "addressed-effect", "mcp-pull")];
const fleetCallers = [...inventoryCallers, ...callers("addressed-send", "ssh-peers")];

export function resolve(specifier, context, nextResolve) {
  if (context.parentURL === new URL("watch-client.mjs", bridge).href &&
      ["./fleet.mjs", "./completion-broker.mjs"].includes(specifier)) {
    return nextResolve(new URL("./watch-install.mjs", import.meta.url).href, context);
  }
  if ((specifier === "./installed-readers.mjs" && publicFaces.includes(context.parentURL)) ||
      (specifier === "./local-address.mjs" && inventoryCallers.includes(context.parentURL))) {
    return nextResolve(fixture, context);
  }
  if (specifier === "./fleet.mjs" && fleetCallers.includes(context.parentURL)) {
    return nextResolve(new URL("./lookup-fleet.mjs", import.meta.url).href, context);
  }
  if (specifier === "./installed-delivery.mjs" && deliveryCallers.includes(context.parentURL)) {
    return nextResolve(deliveryFixture, context);
  }
  return nextResolve(specifier, context);
}
