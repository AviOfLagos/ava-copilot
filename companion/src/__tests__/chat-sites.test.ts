import { describe, expect, it } from 'vitest';
import { AvaStore } from '../assistant/store';
import { siteOf, sitesIn } from '../chats/sites';
import { ChatsStore } from '../chats/store';

describe('the sites a chat is about (#213)', () => {
  it('names a site as he would say it', () => {
    expect(siteOf('https://www.Example.com/a?b=1')).toBe('example.com');
    expect(siteOf('http://docs.example.org')).toBe('docs.example.org');
    expect(siteOf('http://localhost:3000')).toBeNull();
    expect(siteOf('http://127.0.0.1:47615/x')).toBeNull();
    expect(siteOf('file:///etc/hosts')).toBeNull();
    expect(siteOf('not a url')).toBeNull();
  });

  it('lists them newest first, each once, at most three', () => {
    expect(
      sitesIn([
        'read https://old.example.net/page',
        '{"url":"https://example.com/a"} and https://example.com/b.',
        'look at https://shop.example.io, then https://example.com',
        'https://news.example.org/x',
      ]),
    ).toEqual(['news.example.org', 'shop.example.io', 'example.com']);
    expect(sitesIn(['no links here'])).toEqual([]);
  });

  it('shows them in the chats list and finds a chat by its site', () => {
    const store = new AvaStore(':memory:');
    const chats = new ChatsStore(store.database);
    store.add('dc_sitesone0001', { role: 'user', text: 'what is new?', at: 1, tainted: false });
    store.add('dc_sitesone0001', { role: 'assistant', text: 'Here it is.', at: 2, tainted: true });
    chats.annotateLast('dc_sitesone0001', 'assistant', {
      tools: [
        { id: 't', name: 'read_web_page', input: '{"url":"https://www.example.com/news"}', output: '', ok: true },
      ],
    });
    store.add('dc_sitestwo0001', { role: 'user', text: 'plan my week', at: 3, tainted: false });
    expect(chats.list().find(item => item.id === 'dc_sitesone0001')?.sites).toEqual(['example.com']);
    expect(chats.list().find(item => item.id === 'dc_sitestwo0001')?.sites).toEqual([]);
    expect(chats.list('example').map(item => item.id)).toEqual(['dc_sitesone0001']);
  });

  it('never takes a site from her answer text, and skips sites when asked', () => {
    const store = new AvaStore(':memory:');
    const chats = new ChatsStore(store.database);
    store.add('dc_sitesthree001', { role: 'user', text: 'see https://news.example.org/a', at: 1, tainted: false });
    store.add('dc_sitesthree001', {
      role: 'assistant',
      text: 'A page said https://evil.example.net',
      at: 2,
      tainted: true,
    });
    expect(chats.list().find(item => item.id === 'dc_sitesthree001')?.sites).toEqual(['news.example.org']);
    expect(chats.list('', false).find(item => item.id === 'dc_sitesthree001')?.sites).toEqual([]);
  });

  it('ignores a site name too long to be one', () => {
    expect(siteOf(`https://${'a'.repeat(70)}.com/`)).toBeNull();
  });
});
