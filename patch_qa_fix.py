import re
base = r"E:\Claude work\Security\ad_cli_startup_1221\src"

def patch(path, pairs):
    s = open(path, encoding="utf-8").read()
    for old, new in pairs:
        assert s.count(old) == 1, old[:70]
        s = s.replace(old, new, 1)
    open(path, "w", encoding="utf-8", newline="\n").write(s)

# ---- main.js
patch(base + r"\main.js", [
# privateCliReady also needs claude.cmd
("    return !!(marker && marker.version && pkg && pkg.version);\n  } catch (e) {\n    return false;\n  }\n}\n",
 "    if (!(marker && marker.version && pkg && pkg.version)) return false;\n"
 "    // v1.204.2 (QA FAIL 1): an interrupted install can leave a package.json but no launcher; ready means the launcher is really there\n"
 "    return fs.statSync(privateCliCmd()).size > 0;\n  } catch (e) {\n    return false;\n  }\n}\n"
 "// v1.204.2: present from before npm starts until the new CLI is verified; if it is still there at the next start the install was interrupted.\n"
 "function privateCliInstallingFlag() {\n  return path.join(privateCliDir(), \"agent-desktop-cli.installing\");\n}\n"),
# installPrivateCli: flag + marker aside before npm
("  // 2. Install @latest into the private prefix (works where a default-prefix\n",
 "  // v1.204.2 (QA FAIL 1): npm swaps files in place, so an interruption leaves a broken CLI that privateCliReady() used to call ready.\n"
 "  // Take the marker away BEFORE npm runs (agents fall back to the other Claude Code meanwhile) and leave a flag the next start repairs from.\n"
 "  let oldMarker = null;\n"
 "  try { oldMarker = fs.readFileSync(privateCliMarker(), \"utf-8\"); } catch (e) {}\n"
 "  try { fs.writeFileSync(privateCliInstallingFlag(), new Date().toISOString(), \"utf-8\"); } catch (e) {}\n"
 "  try { fs.rmSync(privateCliMarker(), { force: true }); } catch (e) {}\n"
 "  try {\n"
 "  // 2. Install @latest into the private prefix (works where a default-prefix\n"),
("  // 4. Only now mark it ready, so resolveClaudeExecutable() switches over.\n  fs.writeFileSync(\n    privateCliMarker(),\n    JSON.stringify({ version, installedAt: new Date().toISOString() }, null, 2),\n    \"utf-8\"\n  );\n  return version;\n}\n",
 "  // 4. Only now mark it ready, so resolveClaudeExecutable() switches over.\n  fs.writeFileSync(\n    privateCliMarker(),\n    JSON.stringify({ version, installedAt: new Date().toISOString() }, null, 2),\n    \"utf-8\"\n  );\n"
 "  try { fs.rmSync(privateCliInstallingFlag(), { force: true }); } catch (e) {}\n"
 "  return version;\n"
 "  } catch (err) {\n"
 "    // a failed install that left the old CLI working (e.g. offline, npm exit 1) gets its marker back and no repair flag\n"
 "    try {\n"
 "      if (oldMarker && fs.statSync(privateCliCmd()).size > 0) {\n"
 "        const out = await runClaudeCommand(privateCliCmd(), [\"--version\"], { env: { ...process.env, DISABLE_AUTOUPDATER: \"1\" }, timeoutMs: 30 * 1000 }, 1, 0);\n"
 "        if (/\\d+\\.\\d+\\.\\d+/.test(String(out))) {\n"
 "          fs.writeFileSync(privateCliMarker(), oldMarker, \"utf-8\");\n"
 "          fs.rmSync(privateCliInstallingFlag(), { force: true });\n"
 "        }\n"
 "      }\n"
 "    } catch (e2) { /* leave the flag: the next start repairs */ }\n"
 "    throw err;\n"
 "  }\n}\n"),
# startupCliUpdate keeps its promise
("let startupCliUpdating = false;\nasync function startupCliUpdate() {\n  startupCliUpdating = true;\n  try {\n",
 "let startupCliUpdating = false;\nlet startupCliPromise = null; // QA FAIL 2: other start paths await this\n"
 "function startupCliUpdate() {\n  const p = startupCliUpdateImpl();\n  startupCliPromise = p.finally(() => { if (startupCliPromise === p2) startupCliPromise = null; });\n  const p2 = startupCliPromise;\n  return startupCliPromise;\n}\n"
 "async function startupCliUpdateImpl() {\n  startupCliUpdating = true;\n  try {\n"),
("      testMode: testMode.TEST_MODE, platform: process.platform, isVersionNewer, privateReady: privateCliReady,\n",
 "      testMode: testMode.TEST_MODE, platform: process.platform, isVersionNewer, privateReady: privateCliReady,\n"
 "      needsRepair: () => { try { return fs.existsSync(privateCliInstallingFlag()); } catch (e) { return false; } },\n"),
# dispatchBackgroundAgent waits
("function dispatchBackgroundAgent(shell, spawnEnv, sessionCwd, opts = {}) {\n",
 "function dispatchBackgroundAgent(shell, spawnEnv, sessionCwd, opts = {}) {\n"
 "  if (startupCliPromise) { // v1.204.2 (QA FAIL 2): never start a CLI while the start-up install swaps its files\n"
 "    return startupCliPromise.catch(() => {}).then(() => dispatchBackgroundAgent(shell, spawnEnv, sessionCwd, opts));\n  }\n"),
# start-terminal waits
('ipcMain.handle("start-terminal", async (event, { agentPath, cols, rows, knownAgentId }) => {\n  if (ptySessions.has(agentPath)) {\n    return { alreadyRunning: true };\n  }\n',
 'ipcMain.handle("start-terminal", async (event, { agentPath, cols, rows, knownAgentId }) => {\n  if (ptySessions.has(agentPath)) {\n    return { alreadyRunning: true };\n  }\n'
 '  if (startupCliPromise) { try { await startupCliPromise; } catch (e) {} } // v1.204.2 (QA FAIL 2)\n'
 '  if (ptySessions.has(agentPath)) {\n    return { alreadyRunning: true };\n  }\n'),
])

# ---- oneRestartUpdate.js
patch(base + r"\oneRestartUpdate.js", [
('    if (typeof d.privateReady === "function" && !d.privateReady()) return { attempted: false, reason: "no-private-cli" }; // only ever updates the private copy\n    let installed = null, latest = null;\n',
 '    const repair = typeof d.needsRepair === "function" && !!d.needsRepair(); // an earlier install was interrupted: repair even if the version looks current\n'
 '    if (!repair && typeof d.privateReady === "function" && !d.privateReady()) return { attempted: false, reason: "no-private-cli" }; // only ever updates the private copy\n'
 '    let installed = null, latest = null;\n'),
('    const dec = decideCliUpdate({ testMode: d.testMode, platform: d.platform, installed, latest, isVersionNewer: d.isVersionNewer });\n    if (!dec.update) {',
 '    const dec = repair ? { update: true, reason: "repair" } : decideCliUpdate({ testMode: d.testMode, platform: d.platform, installed, latest, isVersionNewer: d.isVersionNewer });\n    if (!dec.update) {'),
])
print("patched")
