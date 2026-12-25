// How the window's processes run JavaScript, on Linux: by the interpreter alone, with no compiler to machine code.
//
// Why: WebKitGTK's page process compiles the scripts it runs often into machine code, and keeps that code, the tables
// that guide the compiling and the counters every function carries for it. For the editor's own scripts with a
// project open that is 53 MB of the page's process, and 72 MB once a person has been through the panels, of the
// 300 MB the whole app may hold at idle. Measured on WebKitGTK 2.52.6 with the reference site open, memory that is
// not a shared library's, read after a collection (docs/plans/thin-client.md, "The page's side"):
//
//   every compiler (the default)                          153 to 159 MB, 182 MB after the panels
//   the first compiler only (`JSC_useDFGJIT=false`)       117 to 137 MB, 137 to 142 MB after the panels
//   no compiler (`JSC_useJIT=false`)                      100 MB,        110 MB after the panels
//
// What it costs, measured in the same runs: switching between the rail's panels takes 1.3 to 1.8 times as long (70
// to 180 ms, not 40 to 100 ms), and a loop that only computes runs about 5 times slower. Launch, the first input and
// opening a project stay inside their limits, which are spent waiting for the server and the site's dev server, not
// computing. The site in the canvas runs by the interpreter too, so a site that computes much (a 3D scene, a physics
// animation) plays slower on the canvas than in a browser. WebAssembly still runs (checked).
//
// The owner's rule is the lightest option that keeps the limits (openspec/config.yaml), so the compiler is off. A
// person who wants it back sets `JSC_useJIT=true` before starting Stacki: a value that is already set is left alone.
//
// Linux only: the variable is WebKitGTK's JavaScriptCore reading its options from the environment. macOS's system
// WebKit does not read them and Windows' WebView2 is another engine.

/** JavaScriptCore's own name for the option, read from the environment by WebKitGTK's processes. */
export const SCRIPT_COMPILER_VARIABLE = 'JSC_useJIT';

/** The variables to add to the shell's environment: the compiler off, or none where it is not ours to say. */
export function scriptEngineVariables(platform: NodeJS.Platform, environment: NodeJS.ProcessEnv): Readonly<Record<string, string>> {
  if (platform !== 'linux' || (environment[SCRIPT_COMPILER_VARIABLE] ?? '') !== '') {
    return {};
  }
  return { [SCRIPT_COMPILER_VARIABLE]: 'false' };
}
