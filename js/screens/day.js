// Day screen: a full day — hobbies for that date, rating, notes and activity.
// Reachable from the calendar and the Tomorrow teaser; today is /today.

import { h } from '../dom.js';
import { fullDateLabel, todayKey } from '../dates.js';
import { TYPES, showsOn, scheduledOn } from '../logic.js';
import { emptyHint, groupLabel, header, hobbyCard } from '../components.js';
import { dayDetail } from '../dayview.js';
import { store } from '../store.js';
import { goBack, navigate } from '../router.js';

export function dayScreen(rawKey) {
  const db = store.db;
  const key = /^\d{4}-\d{2}-\d{2}$/.test(rawKey) ? rawKey : todayKey();
  const isToday = key === todayKey();
  const hobbies = db.hobbies.filter((hobby) => showsOn(hobby, key));
  const scheduled = hobbies.filter((hobby) => hobby.type !== TYPES.OCCASIONAL);
  const occasional = hobbies.filter((hobby) => hobby.type === TYPES.OCCASIONAL);

  const node = h('div', null,
    header({
      title: fullDateLabel(key),
      eyebrow: isToday ? 'Today' : 'Day',
      back: () => goBack('/calendar'),
      right: isToday ? null : [h('button', { class: 'btn btn-ghost btn-sm', text: 'Jump to today', onclick: () => navigate('/today') })],
    }),
    hobbies.length
      ? h('div', null,
        scheduled.length ? groupLabel('Scheduled') : null,
        ...scheduled.map((hobby) => hobbyCard(db, hobby, key, { context: 'day', onOpen: (hh) => navigate(`/hobby/${hh.id}`) })),
        occasional.length ? groupLabel('Occasional') : null,
        ...occasional.map((hobby) => hobbyCard(db, hobby, key, { context: 'day', onOpen: (hh) => navigate(`/hobby/${hh.id}`) })),
      )
      : h('div', { class: 'card' }, emptyHint('No hobbies for this day.')),
    h('div', { style: { height: '12px' } }),
    dayDetail(db, key, { showHead: false }),
    h('div', { style: { height: '12px' } }),
  );
  return { node, wide: false };
}
