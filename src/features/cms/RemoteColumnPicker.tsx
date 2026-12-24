// The pin at the end of a collection table's header: a menu of the
// collection's fields, each checked while it shows as a column. The fields
// come from the collection's template (its fields with no values), read once
// when the menu first opens.
import { Button } from '../../ui/Button';
import { ErrorToast } from '../../ui/ErrorToast';
import { useState } from 'react';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { useTranslate, useTranslateDescribed } from '../../lib/i18n/useTranslate';
import { MenuShell } from '../../ui/Menu';
import { SkeletonRows } from '../../ui/Skeleton';
import { CheckIcon, PinIcon } from '../../ui/Icons';
import { remoteTemplate } from '../../ipc/remoteSource';
import type { RemoteCmsSelection } from './remoteCmsShared';
import { columnFields, type RemoteColumn } from './remoteColumns';

type Fields =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly fields: readonly RemoteColumn[] }
  | { readonly kind: 'failed'; readonly message: string };

const UNDER_THE_PIN = { side: 'bottom', align: 'end', sideOffset: 6 } as const;

export function RemoteColumnPicker(props: {
  readonly projectPath: string;
  readonly selection: RemoteCmsSelection;
  readonly columns: readonly RemoteColumn[];
  readonly onColumns: (columns: readonly RemoteColumn[]) => void;
}) {
  const translate = useTranslate();
  const translateDescribed = useTranslateDescribed();
  const [button, setButton] = useState<HTMLButtonElement | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState<Fields | undefined>(undefined);
  const show = () => {
    setOpen(true);
    if (fields === undefined || fields.kind === 'failed') {
      setFields({ kind: 'loading' });
      const { connection, collection } = props.selection;
      void remoteTemplate(props.projectPath, connection.id, collection).then((template) =>
        setFields(template.ok ? { kind: 'ready', fields: columnFields(template.value.fields) } : { kind: 'failed', message: translateDescribed(template) }),
      );
    }
  };
  const chosen = new Set(props.columns.map((column) => column.name));
  // Toggled in the order the fields come, so the columns keep the schema's order.
  const toggle = (field: RemoteColumn, all: readonly RemoteColumn[]) =>
    props.onColumns(all.filter((each) => (each.name === field.name ? !chosen.has(each.name) : chosen.has(each.name))));
  return (
    <>
      <Button
        ref={(element) => setButton(element ?? undefined)}
        type="button"
        variant="ghost"
        className="remote-cms-pin"
        data-tooltip={translate('cmsRemote.columns.choose')}
        aria-label={translate('cmsRemote.columns.choose')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          show();
        }}
      >
        <PinIcon size={13} />
      </Button>
      <MenuShell
        open={open}
        anchor={button}
        placement={UNDER_THE_PIN}
        label={translate('cmsRemote.columns.choose')}
        onClose={() => setOpen(false)}
        className="more-menu remote-cms-column-menu"
      >
        {() => <ColumnMenu fields={fields} chosen={chosen} onToggle={toggle} />}
      </MenuShell>
    </>
  );
}

function ColumnMenu(props: {
  readonly fields: Fields | undefined;
  readonly chosen: ReadonlySet<string>;
  readonly onToggle: (field: RemoteColumn, all: readonly RemoteColumn[]) => void;
}) {
  const translate = useTranslate();
  const { fields } = props;
  if (fields === undefined || fields.kind === 'loading') {
    return (
      <div className="remote-cms-loading">
        <SkeletonRows count={4} />
      </div>
    );
  }
  if (fields.kind === 'failed') {
    return (
      <>
        <ErrorToast message={fields.message} />
        <p className="remote-cms-empty">{translate('cmsRemote.columns.none')}</p>
      </>
    );
  }
  if (fields.fields.length === 0) {
    return <p className="remote-cms-empty">{translate('cmsRemote.columns.none')}</p>;
  }
  return fields.fields.map((field) => (
    <BaseMenu.Item
      key={field.name}
      nativeButton
      render={<button type="button" />}
      label={field.title}
      closeOnClick={false}
      role="menuitemcheckbox"
      aria-checked={props.chosen.has(field.name)}
      className="more-menu-item"
      onClick={() => props.onToggle(field, fields.fields)}
    >
      {field.title}
      <span className="remote-cms-column-check">{props.chosen.has(field.name) && <CheckIcon size={12} />}</span>
    </BaseMenu.Item>
  ));
}
