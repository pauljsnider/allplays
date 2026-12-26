import { escapeHtml } from './utils.js?v=443399';
import { sharePlayerClip } from './player-replay.js?v=10';

export function renderVideoCards(container, heading, clips) {
    container.removeAttribute('role');
    container.innerHTML = `<div class="grid grid-cols-1 gap-3 lg:grid-cols-2"></div>`;
    const grid = container.firstElementChild;
    function showClips(expanded) {
        const cards = clips.slice(0, expanded ? clips.length : 5).map((clip, index) => {
            const label = `${clip.role} ${clip.gameLabel}`;
            return `
                <article class="relative overflow-hidden rounded-xl border border-gray-200 bg-white min-w-0 self-start ${index && !expanded ? 'w-[85%] shrink-0 snap-start lg:w-full' : ''}">
                    <a class="${index ? 'flex items-stretch' : 'block'}" href="${escapeHtml(clip.play)}"
                       aria-label="${escapeHtml(`Play ${label} ${clip.clock} ${clip.gameDate}`)}">
                        <div class="relative grid shrink-0 place-items-center overflow-hidden bg-slate-800 ${index ? 'w-1/3' : 'aspect-video max-h-64 w-full'}">
                            <img src="${escapeHtml(clip.poster)}" alt="" referrerpolicy="no-referrer" loading="lazy"
                                 class="absolute inset-0 h-full w-full object-cover opacity-80">
                            <span class="relative grid place-items-center rounded-full bg-white text-gray-900 shadow ${index ? 'h-8 w-8' : 'h-12 w-12'}">
                                <svg aria-hidden="true" viewBox="0 0 24 24" class="ml-0.5 h-4 w-4 fill-current"><path d="M5 3v18l16-9z"/></svg>
                            </span>
                        </div>
                        <div class="min-w-0 px-3 pt-2.5 pb-12">
                            <div class="text-sm font-bold break-words text-gray-900">${escapeHtml(label)}</div>
                            <div class="mt-1 text-xs font-medium text-gray-600">${escapeHtml([clip.gameDate, clip.clock].filter(Boolean).join(' · '))}</div>
                        </div>
                    </a>
                    <button type="button" class="absolute bottom-0 ${index ? 'left-1/3' : 'left-0'} px-3 flex min-h-11 items-center gap-1.5 text-sm font-bold text-primary-700">
                        <svg aria-hidden="true" viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M9 10l6-4M9 14l6 4"/></svg>
                        <span aria-live="polite">Share clip</span>
                    </button>
                </article>`;
        });
        const layout = expanded ? 'grid gap-3' : 'flex snap-x gap-3 overflow-x-auto pb-1 lg:grid lg:pb-0';
        grid.innerHTML = cards[0] + (cards.length > 1 ? `<div class="${layout}">${cards.slice(1).join('')}</div>` : '');
        grid.querySelectorAll('img').forEach(img => img.addEventListener('error', () => { img.hidden = true; }));
        grid.querySelectorAll('button').forEach((button, index) => {
            button.addEventListener('click', async () => {
                const status = button.querySelector('span');
                status.textContent = await sharePlayerClip(clips[index].share) || 'Share clip';
                setTimeout(() => { status.textContent = 'Share clip'; }, 3000);
            });
        });
    }
    showClips(false);
    if (clips.length > 5) {
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'text-primary-700 min-h-10 shrink-0 text-sm font-bold';
        const more = `Show all ${clips.length}`;
        toggle.textContent = more;
        toggle.setAttribute('aria-expanded', 'false');
        toggle.addEventListener('click', () => {
            const expanded = toggle.getAttribute('aria-expanded') !== 'true';
            toggle.setAttribute('aria-expanded', String(expanded));
            toggle.textContent = expanded ? 'Show fewer' : more;
            showClips(expanded);
        });
        heading.append(toggle);
    }
}
