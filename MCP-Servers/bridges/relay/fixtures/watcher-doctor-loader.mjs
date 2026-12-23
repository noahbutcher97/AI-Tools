const doctor = new URL("../readiness.mjs", import.meta.url).href;
const readers = [new URL("../local-address.mjs", import.meta.url).href, new URL("../ssh-peers.mjs", import.meta.url).href];
const installation = new URL("./watcher-doctor-install.mjs", import.meta.url).href;

export function resolve(specifier, context, next) {
  if (context.parentURL === doctor && ["./fleet.mjs", "./provider-process.mjs"].includes(specifier) ||
      readers.includes(context.parentURL) && specifier === "./fleet.mjs") {
    return next(installation, context);
  }
  return next(specifier, context);
}
