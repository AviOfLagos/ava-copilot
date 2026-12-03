import { DESKTOP_TWIN_ROUTES, twinOkReplySchema, twinOverviewReplySchema, twinPeopleReplySchema } from '@protocol';
import type { TwinOverview } from '@protocol';
import { useState } from 'react';
import type { ViewProps } from '../registry';
import { Page, Row, Section, Status, Toggle, callView, useView } from '../ui';
import '../inbox/work.css';
import '../knowledge/knowledge.css';
import './twin.css';
import { PeopleSection, TeachSection } from './TwinTeach';
import { QuizSection, TrySection, VoiceSection } from './TwinVoice';
import { learnedLine, writerLine } from './twin-text';
import { Armed, Oops, useAct } from './twin-ui';

/**
 * The Twin page (docs/twin): what it learned from, the people it knows, how he writes, a draft to try, and the blind
 * quiz. Everything here is read from and kept by Ava Brain on this Mac; nothing on this page sends a message.
 */
export function TwinView({ active }: ViewProps) {
  const { loaded, reload } = useView(DESKTOP_TWIN_ROUTES.overview, twinOverviewReplySchema, {
    active,
    everyMs: 6000,
  });
  const on = loaded.state === 'ok' && loaded.data.settings.enabled;
  // Everyone it knows, for the pickers; the People section searches on its own
  const people = useView(DESKTOP_TWIN_ROUTES.people, twinPeopleReplySchema, {
    active: active && on,
    everyMs: 20_000,
  });
  const known = people.loaded.state === 'ok' ? people.loaded.data.people : [];
  const [scope, setScope] = useState('all');
  const { busy, error, act } = useAct(reload);
  const set = (patch: Record<string, unknown>) =>
    void act(() => callView(DESKTOP_TWIN_ROUTES.settings, patch, twinOverviewReplySchema));
  const changed = () => {
    reload();
    people.reload();
  };

  return (
    <Page>
      <header className="work-head">
        <h1>Twin</h1>
        <p className="muted">
          Learns how you write to each person, from your own chats, and drafts replies in your words. It never sends
          anything, and what it learns stays on this Mac.
        </p>
      </header>
      <Oops>{error}</Oops>
      <Status loaded={loaded}>
        {data => (
          <>
            <Section title="Your twin">
              <Row label={data.settings.enabled ? 'On' : 'Off'} hint={learnedLine(data)}>
                <Toggle
                  label="Twin"
                  checked={data.settings.enabled}
                  disabled={busy}
                  onChange={enabled => set({ enabled })}
                />
              </Row>
            </Section>
            {data.settings.enabled ? (
              <>
                <TeachSection overview={data} changed={changed} />
                <PeopleSection active={active} changed={changed} showStyle={setScope} />
                <VoiceSection active={active} people={known} scope={scope} setScope={setScope} />
                <TrySection people={known} />
                <QuizSection stats={data.quiz} changed={reload} />
                <PrivacySection overview={data} busy={busy} set={set} changed={changed} />
              </>
            ) : (
              <div className="empty-line">
                Turn it on, then add an export of your WhatsApp or Instagram chats. Nothing is read until you add it.
              </div>
            )}
          </>
        )}
      </Status>
    </Page>
  );
}

function PrivacySection({
  overview,
  busy,
  set,
  changed,
}: {
  overview: TwinOverview;
  busy: boolean;
  set: (patch: Record<string, unknown>) => void;
  changed: () => void;
}) {
  const { busy: deleting, error, act } = useAct(changed);
  const { settings, writer } = overview;
  return (
    <Section title="Privacy">
      <Row
        label="Read new exports from Downloads"
        hint="Ava reads a WhatsApp, Instagram or Contacts export as soon as you save it to Downloads.">
        <Toggle
          label="Read new exports from Downloads"
          checked={settings.autoImport}
          disabled={busy}
          onChange={autoImport => set({ autoImport })}
        />
      </Row>
      <Row
        label="Let your cloud model help write drafts"
        hint={
          writer === 'cloud'
            ? `${writerLine(writer, settings.cloudDrafts)} It is shown how you write, the message being answered, and a few of your own past replies. Never your contacts or other chats.`
            : writerLine(writer, settings.cloudDrafts)
        }>
        <Toggle
          label="Let your cloud model help write drafts"
          checked={settings.cloudDrafts}
          disabled={busy || writer !== 'cloud'}
          onChange={cloudDrafts => set({ cloudDrafts })}
        />
      </Row>
      <Row
        label="Delete everything the twin learned"
        hint="Removes every chat, person and style it holds on this Mac, and turns it off. Your real chats are not touched.">
        <Armed
          label="Delete everything"
          again="Click again to delete"
          disabled={deleting}
          onConfirm={() =>
            void act(() => callView(DESKTOP_TWIN_ROUTES.forgetAll, { confirm: true }, twinOkReplySchema))
          }
        />
      </Row>
      <Oops>{error}</Oops>
    </Section>
  );
}
