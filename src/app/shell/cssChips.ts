// The CSS fields of the Settings panel and of every form made of its editors draw the code editors' chips. Imported, for
// what it does, before anything that can draw such a field (appPanels.ts withCssChips): the chips bring the Style panel's
// pickers with them, so they load with the first of those panels and never with the shell.
import { useCodeChips } from '../../features/style/codeChips/CodeChips';
import { installCssFieldChips } from '../../ui/cssFieldChips';

installCssFieldChips(useCodeChips);
