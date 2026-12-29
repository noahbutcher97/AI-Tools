import fs from "node:fs";
import { afterEach } from "node:test";

const handles = new Map();

export function holdWriter(file) {
  fs.writeFileSync(file, "");
  handles.set(file, fs.openSync(file, "r"));
}

export function releaseWriter(file) {
  if (!handles.has(file)) return;
  fs.closeSync(handles.get(file));
  handles.delete(file);
}

afterEach(() => {
  for (const file of handles.keys()) releaseWriter(file);
});
