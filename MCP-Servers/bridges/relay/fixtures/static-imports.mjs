import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Parse without linking or evaluating entry points. Keep the experimental VM
// flag confined to this child, including on Node versions before moduleRequests.
export function staticImports() {
  const source = `
    import fs from "node:fs";
    import { SourceTextModule } from "node:vm";
    const files = fs.readdirSync(".").filter(name => name.endsWith(".mjs") && !name.endsWith(".test.mjs"));
    const graph = files.map(name => {
      const mod = new SourceTextModule(fs.readFileSync(name, "utf8"), { identifier: name });
      return [name, mod.moduleRequests?.map(r => r.specifier) ?? mod.dependencySpecifiers];
    });
    process.stdout.write(JSON.stringify(graph));
  `;
  return new Map(JSON.parse(execFileSync(process.execPath,
    ["--experimental-vm-modules", "--no-warnings", "--input-type=module", "-e", source],
    { cwd: fileURLToPath(new URL("../", import.meta.url)), encoding: "utf8" })));
}
