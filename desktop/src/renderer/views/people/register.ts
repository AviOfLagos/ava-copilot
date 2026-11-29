import { registerView } from '../registry';
import { PeopleView } from './PeopleView';

// Two people
const ICON =
  'M9 4a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7zM2 19c0-3.3 3.1-6 7-6s7 2.7 7 6v1H2zM16.5 5a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM17.5 13c2.7.4 4.5 2.6 4.5 5.2V20h-4.5v-1c0-2.3-.9-4.4-2.4-5.9.8-.1 1.6-.1 2.4-.1z';

registerView({ id: 'people', title: 'People', icon: ICON, order: 30, Component: PeopleView });
