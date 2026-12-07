import { Users } from 'lucide-react';
import { registerView } from '../registry';
import { PeopleView } from './PeopleView';

registerView({ id: 'people', title: 'People', icon: Users, order: 30, Component: PeopleView });
