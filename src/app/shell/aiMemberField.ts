// Registers the prop field the AI composer's component-chip popover edits a value with (AiMemberPropField.tsx). Imported
// for what it does, once, by the shell.
import { registerMemberField } from '../../features/ai/mentions/ComponentMembersPopover';
import { MemberPropField } from '../appPanels';

registerMemberField(MemberPropField);
