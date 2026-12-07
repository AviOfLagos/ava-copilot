import { Package } from 'lucide-react';
import { productWidens } from '@protocol';
import type { DesktopWorkspacesReply, MirrorProduct, MirrorWorkspace } from '@protocol';
import { useState } from 'react';
import type { FormEvent } from 'react';
import type { ViewProps } from '../registry';
import { Empty, Page, Row, Section, Status } from '../ui';
import { useWorkspaces, WaitingChip } from '../workspaces/data';
import {
  badNumbers,
  budgetLine,
  confirmWords,
  PRODUCT_GROUPS,
  PRODUCT_HINT,
  productFromForm,
  productToForm,
  shownField,
  waiting,
} from '../workspaces/workspaces-text';
import type { ProductField, ProductForm } from '../workspaces/workspaces-text';

type Change = ReturnType<typeof useWorkspaces>['change'];

/**
 * Each workspace's product profile in the app (docs/desktop-port.md §3, wave 2), in the extension's groups and words.
 * An empty field reads "Not set", never a guess. His edit waits in Ava Brain until the browser saves it, and only on
 * the version he saw; a budget or beta rule raised asks for his second click. What was spent is the ledger's.
 */
export function ProductsView({ active }: ViewProps) {
  const { loaded, change, notes } = useWorkspaces(active);
  const [chosen, setChosen] = useState<string | null>(null);
  return (
    <Page>
      <header className="ws-head">
        <h1>Product</h1>
        <p className="muted">{PRODUCT_HINT}</p>
      </header>
      <Status loaded={loaded}>
        {reply => {
          const workspaces = reply.mirror?.workspaces ?? [];
          const id = chosen && workspaces.some(item => item.id === chosen) ? chosen : (pick(reply) ?? null);
          const workspace = workspaces.find(item => item.id === id) ?? null;
          return (
            <>
              {notes(reply)}
              {workspaces.length ? (
                <label className="ws-pick">
                  Workspace
                  <select value={id ?? ''} onChange={event => setChosen(event.target.value)}>
                    {workspaces.map(item => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                        {reply.mirror?.products.some(product => product.workspaceId === item.id) ? '' : ' (no product)'}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {workspace ? (
                <Product
                  key={`${workspace.id}:${productOf(reply, workspace.id)?.updatedAt ?? 0}`}
                  reply={reply}
                  workspace={workspace}
                  change={change}
                />
              ) : null}
            </>
          );
        }}
      </Status>
    </Page>
  );
}

const productOf = (reply: DesktopWorkspacesReply, id: string) =>
  reply.mirror?.products.find(item => item.workspaceId === id) ?? null;

/** The first workspace with a product, else the default, else the first. */
function pick(reply: DesktopWorkspacesReply): string | undefined {
  const workspaces = reply.mirror?.workspaces ?? [];
  return (
    workspaces.find(item => productOf(reply, item.id))?.id ??
    workspaces.find(item => item.isDefault)?.id ??
    workspaces[0]?.id
  );
}

function Product({
  reply,
  workspace,
  change,
}: {
  reply: DesktopWorkspacesReply;
  workspace: MirrorWorkspace;
  change: Change;
}) {
  const product: MirrorProduct | null = productOf(reply, workspace.id);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<ProductForm>(() => productToForm(product));
  const bad = badNumbers(form);
  const pending = waiting(reply, item => item.kind === 'product-save' && item.workspaceId === workspace.id);
  const ledger = budgetLine(product);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (bad.length) return;
    const profile = productFromForm(form, product);
    const next = { kind: 'product-save' as const, workspaceId: workspace.id, base: product?.updatedAt ?? 0, profile };
    if (await change(next, productWidens(product, profile) ? confirmWords(product, profile) : undefined)) {
      setEditing(false);
    }
  };

  if (!product && !editing) {
    return (
      <Section title={workspace.name}>
        <Empty
          icon={Package}
          title="No product here yet"
          action={
            <button type="button" className="primary" onClick={() => setEditing(true)}>
              Add the product this workspace sells
            </button>
          }>
          Tell Ava what you sell once, and every agent uses the same facts.
        </Empty>
      </Section>
    );
  }

  if (!editing) {
    return (
      <>
        <div className="ws-actions">
          {pending ? <WaitingChip /> : null}
          <button type="button" className="primary" onClick={() => setEditing(true)} disabled={pending}>
            Edit
          </button>
        </div>
        {PRODUCT_GROUPS.map(group => (
          <Section key={group.title} title={group.title}>
            {group.fields.map(field => (
              <Row key={field.key} label={field.label} hint={<Shown field={field} form={form} />} />
            ))}
            {group.title === 'Goals and limits' && ledger ? (
              <Row
                label="Budget, as the ledger counts it"
                hint={`${ledger}. It changes only by an answer in the Inbox.`}
              />
            ) : null}
          </Section>
        ))}
      </>
    );
  }

  return (
    <form className="ws-product-form" onSubmit={event => void save(event)}>
      {PRODUCT_GROUPS.map(group => (
        <Section key={group.title} title={group.title}>
          <div className="settings-form ws-form">
            {group.fields.map(field => (
              <Field
                key={field.key}
                field={field}
                value={form[field.key] ?? ''}
                onChange={value => setForm({ ...form, [field.key]: value })}
              />
            ))}
          </div>
        </Section>
      ))}
      {bad.length ? (
        <p role="alert" className="ws-error">
          Not a number: {bad.join(', ')}.
        </p>
      ) : null}
      <span className="ws-actions">
        <button type="submit" className="primary" disabled={Boolean(bad.length)}>
          Save
        </button>
        <button
          type="button"
          className="ghost"
          onClick={() => {
            setForm(productToForm(product));
            setEditing(false);
          }}>
          Cancel
        </button>
      </span>
    </form>
  );
}

function Shown({ field, form }: { field: ProductField; form: ProductForm }) {
  const text = shownField(field, form);
  return <span className={form[field.key]?.trim() ? '' : 'ws-not-set'}>{text}</span>;
}

function Field({ field, value, onChange }: { field: ProductField; value: string; onChange: (value: string) => void }) {
  if (field.kind === 'select') {
    return (
      <label>
        {field.label}
        <select value={value} onChange={event => onChange(event.target.value)}>
          <option value="">Not set</option>
          {field.options?.map(option => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    );
  }
  if (field.kind === 'lines' || field.kind === 'long') {
    return (
      <label>
        {field.label}
        <textarea
          rows={field.kind === 'lines' ? 3 : 2}
          value={value}
          placeholder="Not set"
          onChange={event => onChange(event.target.value)}
        />
      </label>
    );
  }
  return (
    <label>
      {field.label}
      <input
        value={value}
        inputMode={field.kind === 'number' ? 'decimal' : undefined}
        placeholder="Not set"
        onChange={event => onChange(event.target.value)}
      />
    </label>
  );
}
