import { DESKTOP_TWIN_ROUTES, twinOkReplySchema, twinOverviewReplySchema, twinPeopleReplySchema } from '@protocol';
import type { TwinOverview } from '@protocol';
import { Fingerprint } from 'lucide-react';
import { useState } from 'react';
import { Icon } from '../../icons';
import type { ViewProps } from '../registry';
import { Page, Row, Section, Status, Toggle, callView, useView } from '../ui';
import '../inbox/work.css';
import '../knowledge/knowledge.css';
import './twin.css';
import { PeopleSection, TeachSection } from './TwinTeach';
import { QuizSection, TrySection, VoiceSection } from './TwinVoice';
import { WaitingSection } from './TwinWaiting';
import { CLOUD_SEES, heldMark, keptLine, learnedLine, writerLine } from './twin-text';
import { Armed, Oops, useAct, useFresh } from './twin-ui';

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
  // The sections below keep their own lists: they read again when what the twin holds has changed
  const mark = loaded.state === 'ok' ? heldMark(loaded.data) : '';
  useFresh(mark, people.reload);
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
          Learns how you write to each person, from your own chats, and drafts replies in your words.{' '}
          {keptLine(
            loaded.state === 'ok' ? loaded.data.writer : null,
            loaded.state === 'ok' && loaded.data.settings.cloudDrafts,
          )}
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
                <WaitingSection active={active} mark={mark} />
                <TeachSection overview={data} changed={changed} />
                <PeopleSection active={active} mark={mark} changed={changed} showStyle={setScope} />
                <VoiceSection active={active} mark={mark} people={known} scope={scope} setScope={setScope} />
                <TrySection people={known} />
                <QuizSection stats={data.quiz} changed={reload} />
                <PrivacySection overview={data} busy={busy} set={set} changed={changed} />
              </>
            ) : (
              <section className="intro-card" aria-label="How Twin works">
                <span className="intro-icon" aria-hidden>
                  <Icon icon={Fingerprint} size={22} />
                </span>
                <h2>Replies that sound like you</h2>
                <ol className="intro-steps">
                  <li>
                    <strong>Turn it on</strong> with the switch above.
                  </li>
                  <li>
                    <strong>Add an export of your chats</strong> from WhatsApp, Instagram, Messenger or Telegram. No
                    chat is read until you add it.
                  </li>
                  <li>
                    <strong>Ava drafts replies in your words.</strong> You copy one and send it yourself; Twin never
                    sends anything.
                  </li>
                </ol>
                <p className="muted">
                  It starts with the names and numbers Ava already has under People, which you can switch off.
                </p>
              </section>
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
        hint="Ava reads a WhatsApp, Instagram, Facebook or Contacts export as soon as you save it to Downloads.">
        <Toggle
          label="Read new exports from Downloads"
          checked={settings.autoImport}
          disabled={busy}
          onChange={autoImport => set({ autoImport })}
        />
      </Row>
      <Row
        label="Use the people Ava already knows"
        hint="Names, numbers and email addresses from Ava’s People, so the twin knows who is who. Off removes them from the twin.">
        <Toggle
          label="Use the people Ava already knows"
          checked={settings.hostPeople}
          disabled={busy}
          onChange={hostPeople => set({ hostPeople })}
        />
      </Row>
      <Row
        label="Let your cloud model help write drafts"
        hint={
          writer === 'cloud'
            ? `${writerLine(writer, settings.cloudDrafts)} ${CLOUD_SEES}`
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
