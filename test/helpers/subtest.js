// One named step of a test that runs many: a failure says which step it was, and the first one ends
// the test. Vitest cannot register a test while another runs, so the cases a test finds only as it
// goes (a row per component read, a gesture per mode) are steps of it rather than tests of their own.

/** Run `body` as the step `name`. A failure keeps its own type and diff, with the step's name first. */
async function subtest(name, body) {
  try {
    await body();
  } catch (error) {
    if (error instanceof Error) {
      error.message = `${name}: ${error.message}`;
    }
    throw error;
  }
}

module.exports = { subtest };
