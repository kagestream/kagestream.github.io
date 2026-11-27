// O acesso administrativo agora usa Supabase Auth quando configurado.
// O site continua estático; a proteção real depende das políticas RLS do Supabase.
async function setupAdminGate() {
  if (!document.body.classList.contains('admin-page')) return;
  const gate = document.querySelector('#admin-auth');
  const form = document.querySelector('#admin-auth-form');
  const emailInput = document.querySelector('#admin-email');
  const passwordInput = document.querySelector('#admin-password');
  const error = document.querySelector('#admin-auth-error');
  if (!gate || !form || !emailInput || !passwordInput) return;

  const unlock = () => {
    document.body.classList.remove('admin-locked');
    gate.hidden = true;
    gate.setAttribute('aria-hidden', 'true');
    passwordInput.value = '';
  };

  if (!window.kageDB?.configured) {
    error.hidden = false;
    error.textContent = 'Configure o Supabase em supabase-config.js para entrar no painel.';
    return;
  }

  if (await window.kageDB.estaLogado()) {
    unlock();
    return;
  }

  document.body.classList.add('admin-locked');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    try {
      await window.kageDB.entrar(emailInput.value.trim(), passwordInput.value);
      unlock();
    } catch (loginError) {
      error.hidden = false;
      error.textContent = loginError.message || 'Não foi possível entrar.';
      passwordInput.select();
    }
  });
}

const API = 'https://api.jikan.moe/v4';
const PLACEHOLDER_VIDEO = 'https://storage.googleapis.com/coverr-main/mp4/Mt_Baker.mp4';
const state = { anime: new Map(), current: null, episodes: [], episodeIndex: 0, player: null, hls: null, searchTimer: null };
const PINNED_ANIME = { id: 51064, title: 'Black Summoner', japaneseTitle: '黒の召喚士', image: 'https://i.ytimg.com/vi/4aw4GCkYx7w/hqdefault.jpg', trailer: 'https://i.ytimg.com/vi/4aw4GCkYx7w/maxresdefault.jpg', synopsis: 'Kelvin desperta em um novo mundo sem memórias, mas com habilidades de invocador e uma paixão por batalhas.', score: '6.8', year: '2022', episodes: 12, status: 'Finished Airing', genres: ['Action', 'Adventure', 'Fantasy'], studios: ['Satelight'], type: 'TV' };
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const storage = { get(key, fallback = []) { try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; } }, set(key, value) { localStorage.setItem(key, JSON.stringify(value)); } };
function analyticsEvents() { return storage.get('kage-analytics', []); }
function recordAnalytics(type, animeId, episode) { const events = analyticsEvents(); events.push({ type, animeId: Number(animeId), episode: Number(episode), at: Date.now() }); storage.set('kage-analytics', events.slice(-1000)); if (window.umami?.track) window.umami.track('play_episode', { animeId: Number(animeId), episode: Number(episode), type }); updateAdminDashboard(); }
const favorites = () => storage.get('kage-favorites');
const history = () => storage.get('kage-history');
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function fetchJikan(url, { timeout = 4000, ttl = 6 * 60 * 60 * 1000 } = {}) {
  const key = `jikan:${url}`;
  try {
    const cached = JSON.parse(localStorage.getItem(key));
    if (cached && Date.now() - cached.t < ttl) return cached.d;
  } catch {}
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), d: data })); } catch {}
    return data;
  } catch {
    try {
      const cached = JSON.parse(localStorage.getItem(key));
      if (cached) return cached.d;
    } catch {}
    return null;
  } finally { clearTimeout(timer); }
}
async function api(path) {
  const data = await fetchJikan(`${API}${path}`);
  if (!data) throw new Error('Jikan indisponível');
  return data;
}

function showToast(message) { const toast = $('#toast'); toast.textContent = message; toast.classList.add('show'); clearTimeout(showToast.timer); showToast.timer = setTimeout(() => toast.classList.remove('show'), 2800); }
function extractEmbedSource(value = '') { const cleaned = String(value).trim().replaceAll('\\/', '/').replaceAll('&amp;', '&'); const match = cleaned.match(/<iframe\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i); return (match ? match[1] : cleaned).trim(); }
function upgradeEmbedFields() { [{ id: 'admin-src', label: 'Código iframe ou URL autorizada' }, { id: 'catalog-video-src', label: 'Código iframe ou URL autorizada' }].forEach(({ id, label }) => { const current = $(`#${id}`); if (!current || current.tagName === 'TEXTAREA') return; const area = document.createElement('textarea'); area.id = id; area.rows = 5; area.required = current.required; area.placeholder = 'Cole aqui o código completo do iframe ou uma URL direta .mp4/.m3u8'; current.replaceWith(area); const labelElement = current.closest('label') || document.querySelector(`label[for="${id}"]`); if (labelElement?.firstChild) labelElement.firstChild.textContent = label; }); }
upgradeEmbedFields();
document.addEventListener('submit', async (event) => {
  if (!window.kageDB?.configured || !document.body.classList.contains('admin-page')) return;
  if (event.target.id !== 'catalog-form') return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const form = event.target;
  const videoUrl = extractEmbedSource($('#catalog-video-src').value);
  try {
    const seriesPayload = { titulo: $('#catalog-title').value.trim(), capa_url: $('#catalog-cover').value.trim(), banner_url: $('#catalog-banner').value.trim(), sinopse: $('#catalog-synopsis').value.trim(), ano: Number($('#catalog-year').value) || null, tags: $('#catalog-genres').value.split(',').map(tag => tag.trim()).filter(Boolean) };
    const editingSeriesId = form.dataset.remoteSeriesId;
    if (editingSeriesId) {
      await window.kageDB.atualizarSerie(Number(editingSeriesId), seriesPayload);
      delete form.dataset.remoteSeriesId;
      form.reset();
      showToast('Anime atualizado no Supabase.');
      await loadHome();
      return;
    }
    const serie = await window.kageDB.salvarSerie(seriesPayload);
    await window.kageDB.salvarEpisodio({ serie_id: serie.id, numero: Number($('#catalog-episode').value), titulo: `${serie.titulo} · Episódio ${$('#catalog-episode').value}`, video_url: videoUrl });
    form.reset();
    showToast('Anime e episódio publicados imediatamente.');
    await loadHome();
  } catch (saveError) { showToast(saveError.message || 'Não foi possível salvar no Supabase.'); }
}, true);
document.addEventListener('submit', async (event) => {
  if (!window.kageDB?.configured || !document.body.classList.contains('admin-page') || event.target.id !== 'admin-form') return;
  event.preventDefault();
  event.stopImmediatePropagation();
  try {
    const animeId = Number($('#admin-anime-id').value);
    const remote = (await window.kageDB.listarCatalogo()).find(item => Number(item.id) === animeId);
    if (!remote) throw new Error('Cadastre o anime antes de adicionar episódios.');
    const episodePayload = { serie_id: remote.id, numero: Number($('#admin-episode').value), titulo: `Episódio ${$('#admin-episode').value}`, video_url: extractEmbedSource($('#admin-src').value) };
    if (event.target.dataset.remoteEpisodeId) await window.kageDB.atualizarEpisodio(Number(event.target.dataset.remoteEpisodeId), episodePayload);
    else await window.kageDB.salvarEpisodio(episodePayload);
    delete event.target.dataset.remoteEpisodeId;
    event.target.reset();
    showToast('Episódio publicado imediatamente.');
    window.KAGE_REMOTE_CATALOG = await window.kageDB.listarCatalogo();
    renderAdminList();
  } catch (saveError) { showToast(saveError.message || 'Não foi possível salvar o episódio.'); }
}, true);
function normalizeEmbedUrl(source) { try { const url = new URL(source); const isYouTube = /(^|\.)youtube\.com$|(^|\.)youtube-nocookie\.com$/.test(url.hostname); if (!isYouTube || !url.pathname.startsWith('/embed/')) return source; url.hostname = 'www.youtube-nocookie.com'; url.searchParams.set('controls', '1'); url.searchParams.set('modestbranding', '1'); url.searchParams.set('rel', '0'); url.searchParams.set('iv_load_policy', '3'); url.searchParams.set('playsinline', '1'); url.searchParams.set('fs', '0'); return url.toString(); } catch { return source; } }
function createPlyr(video) { return new Plyr(video, { controls: ['play-large', 'play', 'progress', 'current-time', 'mute', 'volume', 'captions', 'settings'], settings: ['captions', 'quality'], tooltips: { controls: true }, keyboard: { focused: true, global: false } }); }
function setSkeletons(container, count = 6) { container.innerHTML = Array.from({ length: count }, () => '<div class="skeleton skeleton-card"></div>').join(''); }
function normalize(item) { return { id: item.mal_id, title: item.title_english || item.title || 'Anime sem título', japaneseTitle: item.title_japanese || '', image: item.images?.webp?.large_image_url || item.images?.jpg?.large_image_url || '', trailer: item.trailer?.images?.maximum_image_url || item.images?.webp?.large_image_url || '', synopsis: item.synopsis || 'Sinopse indisponível.', score: item.score ? item.score.toFixed(1) : '—', year: item.year || item.aired?.from?.slice(0, 4) || '—', episodes: item.episodes || 0, status: item.status || '—', genres: (item.genres || []).map(g => g.name), studios: (item.studios || []).map(s => s.name), type: item.type || 'TV' }; }
function remember(items) { items.forEach(item => state.anime.set(item.id, item)); return items; }
function catalogAnimeLibrary() { return Object.entries(window.CATALOGO || {}).map(([id, item]) => ({ id: Number(id), title: item.nome || 'Anime sem título', japaneseTitle: '', image: item.capa || '', trailer: item.banner || item.capa || '', synopsis: item.sinopse || 'Sinopse indisponível.', score: item.nota ? Number(item.nota).toFixed(1) : '—', year: item.ano || '—', episodes: item.episodios?.length || 0, status: 'Disponível', genres: item.tags || [], studios: [], type: 'TV' })); }
function remoteAnimeLibrary(items) { return (items || []).map(item => ({ id: Number(item.id), title: item.titulo || 'Anime sem título', japaneseTitle: '', image: item.capa_url || '', trailer: item.banner_url || item.capa_url || '', synopsis: item.sinopse || 'Sinopse indisponível.', score: '—', year: item.ano || '—', episodes: item.episodios?.length || 0, status: 'Disponível', genres: item.tags || [], studios: [], type: 'TV' })); }
function cardTemplate(anime) { const isFavorite = favorites().includes(anime.id); return `<article class="anime-card" data-id="${anime.id}" tabindex="0" aria-label="Ver detalhes de ${escapeHtml(anime.title)}"><div class="anime-poster"><img src="${anime.image}" alt="Capa de ${escapeHtml(anime.title)}" loading="lazy"><span class="card-rating">★ ${anime.score}</span><button class="favorite-toggle ${isFavorite ? 'active' : ''}" data-favorite="${anime.id}" aria-label="${isFavorite ? 'Remover' : 'Adicionar'} ${escapeHtml(anime.title)} ${isFavorite ? 'da' : 'à'} lista">${isFavorite ? '♥' : '♡'}</button></div><h3>${escapeHtml(anime.title)}</h3><p>${anime.year} · ${anime.type}</p></article>`; }
function renderRow(id, items) { const container = $(`#${id}`); container.innerHTML = items.length ? items.map(cardTemplate).join('') : '<div class="empty-state">Nenhum título encontrado.</div>'; bindCards(container); }
function renderGrid(id, items) { const container = $(`#${id}`); container.innerHTML = items.length ? items.map(cardTemplate).join('') : '<div class="empty-state">Sua lista está vazia. Adicione animes pelos cards.</div>'; bindCards(container); }
function bindCards(container = document) { container.querySelectorAll('.anime-card').forEach(card => { card.addEventListener('click', (event) => { if (event.target.closest('[data-favorite]')) return; openDetails(Number(card.dataset.id)); }); card.addEventListener('keydown', event => { if (event.key === 'Enter') openDetails(Number(card.dataset.id)); }); }); container.querySelectorAll('[data-favorite]').forEach(button => button.addEventListener('click', event => { event.stopPropagation(); toggleFavorite(Number(button.dataset.favorite)); })); }
function escapeHtml(value = '') { return String(value).replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char])); }

async function loadHome() {
  if (!$('#season-grid')) {
    if ($('#admin-list') && window.kageDB?.listarCatalogo) {
      window.KAGE_REMOTE_CATALOG = await window.kageDB.listarCatalogo().catch(() => []);
      renderAdminList();
    }
    return;
  }
  ['season-grid', 'popular-grid', 'rated-grid', 'new-grid'].forEach(id => setSkeletons($(`#${id}`), id === 'new-grid' ? 8 : 6));
  try {
    const [seasonData, popularData, ratedData, remoteData] = await Promise.all([
      api('/seasons/now?limit=12').catch(() => ({ data: [] })),
      api('/top/anime?limit=12').catch(() => ({ data: [] })),
      api('/top/anime?filter=favorite&limit=12').catch(() => ({ data: [] })),
      window.kageDB?.listarCatalogo?.().catch(() => []) || Promise.resolve([])
    ]);
    window.KAGE_REMOTE_CATALOG = remoteData || [];
    if ($('#admin-list')) renderAdminList();
    const season = remember((seasonData.data || []).map(normalize)); const registered = remember([...remoteAnimeLibrary(remoteData), ...catalogAnimeLibrary()]); const radar = remember([PINNED_ANIME, ...registered, ...season.filter(item => item.id !== PINNED_ANIME.id)]); const popular = remember((popularData.data || []).map(normalize)); const rated = remember((ratedData.data || []).map(normalize));
    renderRow('season-grid', radar); renderRow('popular-grid', popular); renderRow('rated-grid', rated); renderGrid('new-grid', radar.slice().reverse());
    const hero = season[0] || popular[0] || registered[0] || PINNED_ANIME; if (hero) setHero(hero);
  } catch { ['season-grid', 'popular-grid', 'rated-grid', 'new-grid'].forEach(id => { $(`#${id}`).innerHTML = '<div class="empty-state">A Jikan demorou para responder. Recarregue a página em alguns segundos.</div>'; }); $('#hero-title').textContent = 'Seu próximo anime começa aqui'; $('#hero-copy').textContent = 'Não foi possível carregar o destaque agora.'; }
  refreshRadarWithCustomAnime();
  renderPersonalSections();
}
function setHero(anime) { $('#hero-title').textContent = anime.title; $('#hero-copy').textContent = anime.synopsis; $('#hero-backdrop').style.backgroundImage = `url("${anime.trailer || anime.image}")`; $('#hero-meta').innerHTML = `<span>★ ${anime.score}</span><span>${anime.year}</span><span>${anime.type}</span><span>${anime.episodes || '?'} eps</span>`; $('#hero-watch').onclick = () => openDetails(anime.id); $('#hero-more').onclick = () => toggleFavorite(anime.id); }
function renderPersonalSections() { if (!$('#favorites-grid')) return; const fav = favorites().map(id => state.anime.get(id)).filter(Boolean); $('#favorites-count').textContent = favorites().length; renderGrid('favorites-grid', fav); const watched = history().map(entry => state.anime.get(entry.id) || entry).filter(Boolean); $('#continue-watching').hidden = !watched.length; if (watched.length) renderGrid('history-grid', watched); }
function toggleFavorite(id) { const list = favorites(); const index = list.indexOf(id); if (index >= 0) { list.splice(index, 1); showToast('Removido da sua lista.'); } else { list.unshift(id); showToast('Adicionado à sua lista.'); } storage.set('kage-favorites', list); refreshAllCards(); renderPersonalSections(); }
function refreshAllCards() { $$('.anime-card').forEach(card => { const button = card.querySelector('[data-favorite]'); if (!button) return; const active = favorites().includes(Number(button.dataset.favorite)); button.classList.toggle('active', active); button.textContent = active ? '♥' : '♡'; }); }

{

async function openDetails(id) { const local = state.anime.get(id); if (!local) return; $('#details-modal').classList.add('open'); $('#details-modal').setAttribute('aria-hidden', 'false'); $('#details-cover').style.backgroundImage = `url("${local.image}")`; $('#details-title').textContent = local.title; $('#details-meta').innerHTML = `<span>★ ${local.score}</span><span>${local.year}</span><span>${local.status}</span><span>${local.studios.join(', ') || 'Estúdio não informado'}</span>`; $('#details-synopsis').textContent = local.synopsis; $('#details-tags').innerHTML = (local.genres.length ? local.genres : ['Anime']).map(tag => `<span class="tag">${escapeHtml(tag)}</span>`).join(''); $('#episode-list').innerHTML = '<div class="empty-state">Carregando episódios...</div>'; $('#episode-status').textContent = 'consultando Jikan'; $('#details-play').onclick = () => openPlayer(local, 0); try { const data = await api(`/anime/${id}/episodes?page=1`); state.episodes = data.data || []; $('#episode-status').textContent = data.pagination?.last_visible_page > 1 ? `${state.episodes.length}+ episódios` : `${state.episodes.length} episódios`; $('#episode-list').innerHTML = state.episodes.length ? state.episodes.map((episode, index) => `<button class="episode-button" data-episode-index="${index}">${episode.mal_id || index + 1}</button>`).join('') : '<div class="empty-state">Episódios não disponíveis na API.</div>'; $$('.episode-button').forEach(button => button.onclick = () => openPlayer(local, Number(button.dataset.episodeIndex))); } catch { $('#episode-status').textContent = 'indisponível'; $('#episode-list').innerHTML = '<div class="empty-state">Não foi possível buscar os episódios agora.</div>'; } }
}
function closeDetails() { $('#details-modal').classList.remove('open'); $('#details-modal').setAttribute('aria-hidden', 'true'); }

function localEpisodeNumbers(id) { return Object.keys(allVideoLibrary()?.[id] || {}).map(Number).filter(Number.isFinite).sort((a, b) => a - b); }
async function openDetails(id) { const local = state.anime.get(id); if (!local) return; $('#details-modal').classList.add('open'); $('#details-modal').setAttribute('aria-hidden', 'false'); $('#details-cover').style.backgroundImage = `url("${local.image}")`; $('#details-title').textContent = local.title; $('#details-meta').innerHTML = `<span>★ ${local.score}</span><span>${local.year}</span><span>${local.status}</span><span>${local.studios.join(', ') || 'Estúdio não informado'}</span>`; $('#details-synopsis').textContent = local.synopsis; $('#details-tags').innerHTML = (local.genres.length ? local.genres : ['Anime']).map(tag => `<span class="tag">${escapeHtml(tag)}</span>`).join(''); $('#episode-list').innerHTML = '<div class="empty-state">Carregando episódios...</div>'; $('#episode-status').textContent = 'consultando Jikan'; $('#details-play').onclick = () => openPlayer(local, 0); try { const data = await api(`/anime/${id}/episodes?page=1`); state.episodes = data.data || []; } catch { state.episodes = []; } const localEpisodes = localEpisodeNumbers(id); if (!state.episodes.length && localEpisodes.length) state.episodes = localEpisodes.map(number => ({ mal_id: number })); $('#episode-status').textContent = state.episodes.length ? `${state.episodes.length}${localEpisodes.length ? ' cadastrados' : ''} episódios` : 'indisponível'; $('#episode-list').innerHTML = state.episodes.length ? state.episodes.map((episode, index) => `<button class="episode-button" data-episode-index="${index}">${episode.mal_id || index + 1}</button>`).join('') : '<div class="empty-state">Episódios não disponíveis. Cadastre um vídeo no painel.</div>'; $$('.episode-button').forEach(button => button.onclick = () => openPlayer(local, Number(button.dataset.episodeIndex))); }

function openPlayer(anime, index = 0) { closeDetails(); state.current = anime; state.episodeIndex = index; $('#player-view').classList.add('open'); $('#player-view').setAttribute('aria-hidden', 'false'); $('#player-title').textContent = `${anime.title} · Episódio ${episodeNumber()}`; $('#player-favorite').textContent = favorites().includes(anime.id) ? '♥' : '♡'; $('#player-favorite').onclick = () => toggleFavorite(anime.id); $('#player-episode-select').innerHTML = (state.episodes.length ? state.episodes : [{ mal_id: 1 }]).map((episode, i) => `<option value="${i}">Episódio ${episode.mal_id || i + 1}</option>`).join(''); $('#player-episode-select').value = index; $('#player-episode-select').onchange = event => loadEpisode(Number(event.target.value)); loadEpisode(index); saveHistory(anime); }
function episodeNumber() { return state.episodes[state.episodeIndex]?.mal_id || state.episodeIndex + 1; }
function loadEpisodeFromStatic(index) { state.episodeIndex = index; const anime = state.current; if (!anime) return; $('#player-title').textContent = `${anime.title} · Episódio ${episodeNumber()}`; $('#player-episode-select').value = index; const registered = window.VIDEO_LIBRARY?.[anime.id]?.[episodeNumber()]; destroyPlayer(); const video = $('#video-player'); const iframe = $('#video-iframe'); const placeholder = $('#player-placeholder'); video.hidden = true; iframe.hidden = true; placeholder.hidden = true; if (!registered) { video.hidden = false; video.src = PLACEHOLDER_VIDEO; state.player = createPlyr(video); return; } if (registered.type === 'iframe') { iframe.src = normalizeEmbedUrl(registered.src); iframe.hidden = false; return; } video.hidden = false; if (registered.type === 'm3u8' && window.Hls?.isSupported()) { state.hls = new Hls(); state.hls.loadSource(registered.src); state.hls.attachMedia(video); state.hls.on(Hls.Events.MANIFEST_PARSED, () => { state.player = createPlyr(video); }); } else { video.src = registered.src; state.player = createPlyr(video); } }
function destroyPlayer() { if (state.player) { state.player.destroy(); state.player = null; } if (state.hls) { state.hls.destroy(); state.hls = null; } const video = $('#video-player'); video.pause(); video.removeAttribute('src'); video.load(); $('#video-iframe').src = 'about:blank'; }
function closePlayer() { destroyPlayer(); $('#player-view').classList.remove('open'); $('#player-view').setAttribute('aria-hidden', 'true'); }
function saveHistory(anime) { const list = history().filter(item => item.id !== anime.id); list.unshift({ ...anime, watchedAt: Date.now() }); storage.set('kage-history', list.slice(0, 12)); renderPersonalSections(); }

async function search(query) { const trimmed = query.trim(); if (!trimmed) { $('#search-section').hidden = true; return; } $('#search-section').hidden = false; $('#search-title').textContent = `Resultados para “${trimmed}”`; setSkeletons($('#search-grid'), 8); try { const data = await api(`/anime?q=${encodeURIComponent(trimmed)}&limit=12&sfw=true`); renderGrid('search-grid', remember(data.data.map(normalize))); } catch { $('#search-grid').innerHTML = '<div class="empty-state">Busca indisponível no momento. Tente novamente.</div>'; } }

if ($('#search-form')) { $('#search-form').addEventListener('submit', event => { event.preventDefault(); search($('#search-input').value); }); $('#search-input').addEventListener('input', event => { clearTimeout(state.searchTimer); state.searchTimer = setTimeout(() => search(event.target.value), 500); }); $('#clear-search').onclick = () => { $('#search-input').value = ''; $('#search-section').hidden = true; }; }
if ($('#close-player')) { $$('[data-close-modal]').forEach(element => element.addEventListener('click', closeDetails)); $('#close-player').onclick = closePlayer; $('#prev-episode').onclick = () => state.episodeIndex > 0 && loadEpisode(state.episodeIndex - 1); $('#next-episode').onclick = () => state.episodeIndex < (state.episodes.length - 1) && loadEpisode(state.episodeIndex + 1); $('#menu-toggle').onclick = () => $('.main-nav').classList.toggle('open'); $$('.carousel-controls button').forEach(button => button.onclick = () => { const row = $(`#${button.dataset.target}`); row.scrollBy({ left: Number(button.dataset.direction) * row.clientWidth * .8, behavior: 'smooth' }); }); }
document.addEventListener('keydown', event => { if (event.key === 'Escape') { closeDetails(); closePlayer(); } });
if ($('#next-episode-card')) $('#next-episode-card').onclick = () => { if (state.episodeIndex < state.episodes.length - 1) loadEpisode(state.episodeIndex + 1); };
document.addEventListener('click', event => { if (event.target.closest('#details-play, #next-episode-card') && state.current) recordAnalytics('play', state.current.id, episodeNumber()); });
if ($('#contact-form')) $('#contact-form').addEventListener('submit', event => { event.preventDefault(); event.currentTarget.reset(); showToast('Mensagem salva como demonstração. Conecte um serviço de formulários para receber envios.'); });
setupAdminGate();
loadHome();

function localVideoLibrary() { return storage.get('kage-videos', {}); }
function allVideoLibrary() { const local = localVideoLibrary(); const merged = JSON.parse(JSON.stringify(window.VIDEO_LIBRARY || {})); Object.entries(local).forEach(([animeId, episodes]) => { merged[animeId] = { ...(merged[animeId] || {}), ...episodes }; }); return merged; }
{
function renderAdminListLegacy() { const entries = Object.entries(localVideoLibrary()).flatMap(([animeId, episodes]) => Object.entries(episodes).map(([episode, video]) => ({ animeId, episode, ...video }))); $('#admin-list').innerHTML = entries.length ? entries.map(entry => `<div class="admin-item"><div><strong>MAL ${escapeHtml(entry.animeId)} · Episódio ${escapeHtml(entry.episode)}</strong><span>${escapeHtml(entry.type)} · ${escapeHtml(entry.src)}</span></div><div class="admin-item-actions"><button class="text-button" data-edit-video="${entry.animeId}:${entry.episode}" type="button">Editar</button><button class="icon-button" data-remove-video="${entry.animeId}:${entry.episode}" aria-label="Remover cadastro">×</button></div></div>`).join('') : '<p class="muted-copy">Nenhum vídeo cadastrado neste navegador.</p>'; $$('#admin-list [data-edit-video]').forEach(button => button.onclick = () => { const [animeId, episode] = button.dataset.editVideo.split(':'); const video = localVideoLibrary()?.[animeId]?.[episode]; if (!video) return; $('#admin-anime-id').value = animeId; $('#admin-episode').value = episode; $('#admin-type').value = video.type; $('#admin-src').value = video.src; $('#admin-form').scrollIntoView({ behavior: 'smooth', block: 'center' }); showToast('Vídeo carregado para edição.'); }); $$('#admin-list [data-remove-video]').forEach(button => button.onclick = () => { const [animeId, episode] = button.dataset.removeVideo.split(':'); const library = localVideoLibrary(); delete library[animeId][episode]; if (!Object.keys(library[animeId]).length) delete library[animeId]; storage.set('kage-videos', library); renderAdminList(); showToast('Cadastro removido.'); }); }
}
function animeDisplayName(animeId) { const catalog = customAnimeLibrary(); const item = catalog[animeId] || catalog[Number(animeId)]; if (item?.title) return item.title; if (String(animeId) === String(PINNED_ANIME.id)) return PINNED_ANIME.title; return `Anime MAL ${animeId}`; }
function renderAdminList() { const groups = Object.entries(localVideoLibrary()).map(([animeId, episodes]) => ({ animeId, title: animeDisplayName(animeId), episodes: Object.entries(episodes).sort(([a], [b]) => Number(a) - Number(b)).map(([episode, video]) => ({ animeId, episode, ...video })) })).filter(group => group.episodes.length); $('#admin-list').innerHTML = groups.length ? groups.map(group => `<section class="admin-group"><div class="admin-group-head"><strong>▾ ${escapeHtml(group.title)} <span>(MAL ${escapeHtml(group.animeId)})</span></strong><button class="text-button" data-add-episode="${escapeHtml(group.animeId)}" type="button">＋ Episódio</button></div><div class="admin-episodes">${group.episodes.map(entry => `<div class="admin-item"><div><strong>Episódio ${escapeHtml(entry.episode)}</strong><span>${escapeHtml(entry.type)} · ${escapeHtml(entry.src)}</span></div><div class="admin-item-actions"><button class="text-button" data-edit-video="${entry.animeId}:${entry.episode}" type="button">Editar</button><button class="icon-button" data-remove-video="${entry.animeId}:${entry.episode}" aria-label="Remover cadastro">×</button></div></div>`).join('')}</div></section>`).join('') : '<p class="muted-copy">Nenhum vídeo cadastrado neste navegador.</p>'; $$('#admin-list [data-add-episode]').forEach(button => button.onclick = () => { const animeId = button.dataset.addEpisode; const episodes = localVideoLibrary()[animeId] || {}; const nextEpisode = Math.max(0, ...Object.keys(episodes).map(Number).filter(Number.isFinite)) + 1; $('#admin-anime-id').value = animeId; $('#admin-episode').value = nextEpisode; $('#admin-type').value = 'iframe'; $('#admin-src').value = ''; $('#admin-form').scrollIntoView({ behavior: 'smooth', block: 'center' }); $('#admin-src').focus(); showToast(`Novo episódio de ${animeDisplayName(animeId)}.`); }); $$('#admin-list [data-edit-video]').forEach(button => button.onclick = () => { const [animeId, episode] = button.dataset.editVideo.split(':'); const video = localVideoLibrary()?.[animeId]?.[episode]; if (!video) return; $('#admin-anime-id').value = animeId; $('#admin-episode').value = episode; $('#admin-type').value = video.type; $('#admin-src').value = video.src; $('#admin-form').scrollIntoView({ behavior: 'smooth', block: 'center' }); }); $$('#admin-list [data-remove-video]').forEach(button => button.onclick = () => { const [animeId, episode] = button.dataset.removeVideo.split(':'); const library = localVideoLibrary(); delete library[animeId][episode]; if (!Object.keys(library[animeId]).length) delete library[animeId]; storage.set('kage-videos', library); renderAdminList(); showToast('Cadastro removido.'); }); }
function remoteVideoGroups() { return (window.KAGE_REMOTE_CATALOG || []).map(item => ({ animeId: String(item.id), title: item.titulo || `Anime ${item.id}`, remote: true, seriesId: item.id, episodes: (item.episodios || []).slice().sort((a, b) => Number(a.numero) - Number(b.numero)).map(ep => ({ animeId: String(item.id), episode: ep.numero, remoteId: ep.id, type: 'iframe', src: ep.video_url || '' })) })).filter(group => group.episodes.length); }
function renderAdminList() {
  const groupsById = new Map(remoteVideoGroups().map(group => [group.animeId, group]));
  Object.entries(localVideoLibrary()).forEach(([animeId, episodes]) => {
    const localEpisodes = Object.entries(episodes).sort(([a], [b]) => Number(a) - Number(b)).map(([episode, video]) => ({ animeId, episode, ...video }));
    const existing = groupsById.get(animeId);
    if (existing) existing.episodes = [...existing.episodes, ...localEpisodes.filter(local => !existing.episodes.some(remote => String(remote.episode) === String(local.episode)))];
    else groupsById.set(animeId, { animeId, title: animeDisplayName(animeId), episodes: localEpisodes });
  });
  const groups = [...groupsById.values()].filter(group => group.episodes.length);
  $('#admin-list').innerHTML = groups.length ? groups.map(group => `<section class="admin-group"><div class="admin-group-head"><strong>▾ ${escapeHtml(group.title)} <span>(MAL ${escapeHtml(group.animeId)})</span></strong><div>${group.remote ? `<button class="text-button" data-edit-series="${escapeHtml(group.seriesId)}" type="button">Editar anime</button>` : ''}<button class="text-button" data-add-episode="${escapeHtml(group.animeId)}" type="button">＋ Episódio</button></div></div><div class="admin-episodes">${group.episodes.map(entry => `<div class="admin-item"><div><strong>Episódio ${escapeHtml(entry.episode)}</strong><span>${escapeHtml(entry.type)} · ${escapeHtml(entry.src)}${group.remote ? ' · Supabase' : ''}</span></div><div class="admin-item-actions">${group.remote ? `<button class="text-button" data-edit-remote="${escapeHtml(entry.remoteId)}" data-series-id="${escapeHtml(group.seriesId)}" type="button">Editar</button>` : `<button class="text-button" data-edit-video="${entry.animeId}:${entry.episode}" type="button">Editar</button><button class="icon-button" data-remove-video="${entry.animeId}:${entry.episode}" aria-label="Remover cadastro">×</button>`}</div></div>`).join('')}</div></section>`).join('') : '<p class="muted-copy">Nenhum vídeo cadastrado.</p>';
  $$('#admin-list [data-add-episode]').forEach(button => button.onclick = () => { const animeId = button.dataset.addEpisode; const remote = remoteVideoGroups().find(group => group.animeId === animeId); const local = localVideoLibrary()[animeId]; const episodes = [...(remote?.episodes || []), ...Object.entries(local || {}).map(([episode]) => ({ episode }))]; const nextEpisode = Math.max(0, ...episodes.map(item => Number(item.episode)).filter(Number.isFinite)) + 1; $('#admin-anime-id').value = animeId; $('#admin-episode').value = nextEpisode; $('#admin-type').value = 'iframe'; $('#admin-src').value = ''; $('#admin-form').scrollIntoView({ behavior: 'smooth', block: 'center' }); $('#admin-src').focus(); showToast(`Novo episódio de ${animeDisplayName(animeId)}.`); });
  $$('#admin-list [data-edit-video]').forEach(button => button.onclick = () => { const [animeId, episode] = button.dataset.editVideo.split(':'); const video = localVideoLibrary()?.[animeId]?.[episode]; if (!video) return; $('#admin-anime-id').value = animeId; $('#admin-episode').value = episode; $('#admin-type').value = video.type; $('#admin-src').value = video.src; $('#admin-form').scrollIntoView({ behavior: 'smooth', block: 'center' }); });
  $$('#admin-list [data-edit-remote]').forEach(button => button.onclick = () => { const series = (window.KAGE_REMOTE_CATALOG || []).find(item => String(item.id) === String(button.dataset.seriesId)); const episode = series?.episodios?.find(item => String(item.id) === String(button.dataset.editRemote)); if (!episode) return; $('#admin-anime-id').value = series.id; $('#admin-episode').value = episode.numero; $('#admin-type').value = 'iframe'; $('#admin-src').value = episode.video_url || ''; $('#admin-form').dataset.remoteEpisodeId = episode.id; $('#admin-form').scrollIntoView({ behavior: 'smooth', block: 'center' }); $('#admin-src').focus(); showToast('Episódio remoto carregado para edição.'); });
  $$('#admin-list [data-edit-series]').forEach(button => button.onclick = () => { const series = (window.KAGE_REMOTE_CATALOG || []).find(item => String(item.id) === String(button.dataset.editSeries)); if (!series) return; $('#catalog-title').value = series.titulo || ''; $('#catalog-year').value = series.ano || ''; $('#catalog-genres').value = (series.tags || []).join(', '); $('#catalog-synopsis').value = series.sinopse || ''; $('#catalog-cover').value = series.capa_url || ''; $('#catalog-banner').value = series.banner_url || ''; $('#catalog-form').dataset.remoteSeriesId = series.id; $('#catalog-form').scrollIntoView({ behavior: 'smooth', block: 'center' }); showToast('Anime remoto carregado para edição.'); });
  $$('#admin-list [data-remove-video]').forEach(button => button.onclick = () => { const [animeId, episode] = button.dataset.removeVideo.split(':'); const library = localVideoLibrary(); delete library[animeId][episode]; if (!Object.keys(library[animeId]).length) delete library[animeId]; storage.set('kage-videos', library); renderAdminList(); showToast('Cadastro local removido.'); });
}
function exportVideoJson() { const payload = JSON.stringify(localVideoLibrary(), null, 2); const blob = new Blob([payload], { type: 'application/json' }); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = 'videos-export.json'; link.click(); URL.revokeObjectURL(url); showToast('JSON exportado.'); }
function loadEpisode(index) { state.episodeIndex = index; const anime = state.current; if (!anime) return; $('#player-title').textContent = `${anime.title} · Episódio ${episodeNumber()}`; $('#player-episode-select').value = index; const registered = allVideoLibrary()?.[anime.id]?.[episodeNumber()]; destroyPlayer(); const video = $('#video-player'); const iframe = $('#video-iframe'); const placeholder = $('#player-placeholder'); video.hidden = true; iframe.hidden = true; placeholder.hidden = true; if (!registered) { video.hidden = false; video.src = PLACEHOLDER_VIDEO; state.player = createPlyr(video); return; } if (registered.type === 'iframe') { iframe.src = normalizeEmbedUrl(registered.src); iframe.hidden = false; return; } video.hidden = false; if (registered.type === 'm3u8' && window.Hls?.isSupported()) { state.hls = new Hls(); state.hls.loadSource(registered.src); state.hls.attachMedia(video); state.hls.on(Hls.Events.MANIFEST_PARSED, () => { state.player = createPlyr(video); }); } else { video.src = registered.src; state.player = createPlyr(video); } }
$('#admin-form').addEventListener('submit', event => { event.preventDefault(); const animeId = $('#admin-anime-id').value.trim(); const episode = $('#admin-episode').value.trim(); const type = $('#admin-type').value; const src = extractEmbedSource($('#admin-src').value); if (type === 'iframe' && !src) { showToast('Cole um código iframe válido.'); return; } const library = localVideoLibrary(); library[animeId] = library[animeId] || {}; library[animeId][episode] = { type, src }; storage.set('kage-videos', library); event.currentTarget.reset(); renderAdminList(); showToast(`Vídeo salvo: MAL ${animeId}, episódio ${episode}.`); });
$('#clear-videos').addEventListener('click', () => { storage.set('kage-videos', {}); renderAdminList(); showToast('Cadastros locais removidos.'); });
$('#export-videos').addEventListener('click', exportVideoJson);
renderAdminList();

function customAnimeLibrary() { return storage.get('kage-catalog', {}); }
function renderCatalogList() { const items = Object.values(customAnimeLibrary()); $('#catalog-list').innerHTML = items.length ? `<h3>Catálogo cadastrado</h3>${items.map(item => `<div class="admin-item"><div><strong>${escapeHtml(item.title)} · ${escapeHtml(item.year)}</strong><span>${escapeHtml(item.genres.join(', '))} · MAL ${escapeHtml(item.id)}</span></div><button class="text-button" data-edit-catalog="${item.id}" type="button">Editar anime</button></div>`).join('')}` : ''; $$('#catalog-list [data-edit-catalog]').forEach(button => button.onclick = () => { const id = Number(button.dataset.editCatalog); const item = customAnimeLibrary()[id]; if (!item) return; const video = localVideoLibrary()?.[id]?.[String(item.episode || 1)] || Object.values(localVideoLibrary()?.[id] || {})[0]; $('#catalog-title').value = item.title || ''; $('#catalog-mal-id').value = item.id || ''; $('#catalog-year').value = item.year || ''; $('#catalog-score').value = item.score === '—' ? '' : item.score || ''; $('#catalog-genres').value = (item.genres || []).join(', '); $('#catalog-synopsis').value = item.synopsis || ''; $('#catalog-cover').value = item.image || ''; $('#catalog-banner').value = item.trailer || ''; $('#catalog-episode').value = video ? Object.keys(localVideoLibrary()[id]).find(key => localVideoLibrary()[id][key] === video) || 1 : 1; $('#catalog-video-type').value = video?.type || 'iframe'; $('#catalog-video-src').value = video?.src || ''; $('#catalog-preview').style.backgroundImage = item.image ? `url("${item.image}")` : ''; $('#catalog-preview').classList.toggle('has-image', Boolean(item.image)); $('#catalog-form').scrollIntoView({ behavior: 'smooth', block: 'center' }); showToast('Anime carregado para edição.'); }); }
function refreshRadarWithCustomAnime() { const custom = Object.values(customAnimeLibrary()); const all = [PINNED_ANIME, ...custom, ...Array.from(state.anime.values())].filter((anime, index, list) => list.findIndex(item => item.id === anime.id) === index); all.forEach(anime => state.anime.set(anime.id, anime)); const radar = $('#season-grid'); if (!radar) return; if (!radar.querySelector('.anime-card[data-id="51064"]') || custom.length) renderRow('season-grid', all); }
function exportCatalogJson() { const source = customAnimeLibrary(); const videos = localVideoLibrary(); const catalogo = Object.fromEntries(Object.entries(source).map(([id, anime]) => [String(id), { nome: anime.title, ano: Number(anime.year) || anime.year, tags: anime.genres || [], capa: anime.image || '', banner: anime.trailer || '', sinopse: anime.synopsis || '', episodios: Object.entries(videos[id] || {}).map(([episode, video]) => ({ numero: Number(episode), tipo: video.type, url: video.src })) }])); const payload = `const CATALOGO = ${JSON.stringify(catalogo, null, 2)};`; const blob = new Blob([payload], { type: 'application/javascript' }); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = 'catalogo.js'; link.click(); URL.revokeObjectURL(url); showToast('CATALOGO exportado no formato JavaScript.'); }
$('#catalog-cover').addEventListener('input', event => { const preview = $('#catalog-preview'); preview.style.backgroundImage = `url("${event.target.value}")`; preview.classList.toggle('has-image', Boolean(event.target.value)); });
$('#catalog-form').addEventListener('submit', event => { event.preventDefault(); const id = Number($('#catalog-mal-id').value); const videoType = $('#catalog-video-type').value; const videoSrc = extractEmbedSource($('#catalog-video-src').value); if (videoType === 'iframe' && !videoSrc) { showToast('Cole um código iframe válido.'); return; } const anime = { id, title: $('#catalog-title').value.trim(), image: $('#catalog-cover').value.trim(), trailer: $('#catalog-banner').value.trim() || $('#catalog-cover').value.trim(), synopsis: $('#catalog-synopsis').value.trim() || 'Sinopse não informada.', score: $('#catalog-score').value || '—', year: $('#catalog-year').value, episodes: Number($('#catalog-episode').value), status: 'Disponível', genres: $('#catalog-genres').value.split(',').map(tag => tag.trim()).filter(Boolean), studios: [], type: 'TV' }; const catalog = customAnimeLibrary(); catalog[id] = anime; storage.set('kage-catalog', catalog); const videos = localVideoLibrary(); videos[id] = videos[id] || {}; videos[id][$('#catalog-episode').value] = { type: videoType, src: videoSrc }; storage.set('kage-videos', videos); state.anime.set(id, anime); event.currentTarget.reset(); $('#catalog-preview').style.backgroundImage = ''; $('#catalog-preview').classList.remove('has-image'); renderCatalogList(); renderAdminList(); refreshRadarWithCustomAnime(); showToast(`${anime.title} cadastrado no radar.`); });
$('#export-catalog').addEventListener('click', exportCatalogJson);
renderCatalogList();
function updateAdminDashboard() { if (!$('#metric-anime-count')) return; const catalog = customAnimeLibrary(); const animeIds = new Set([String(PINNED_ANIME.id), ...Object.keys(catalog)]); const videos = allVideoLibrary(); const episodeCount = Object.values(videos).reduce((total, episodes) => total + Object.keys(episodes || {}).length, 0); const events = analyticsEvents().filter(event => event.type === 'play'); const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000; const recent = events.filter(event => event.at >= cutoff); const format = value => Number(value).toLocaleString('pt-BR'); $('#metric-anime-count').textContent = format(animeIds.size); $('#metric-episode-count').textContent = format(episodeCount); $('#metric-user-count').textContent = '—'; $('#metric-view-count').textContent = format(events.length); $('#metric-anime-change').textContent = `${Object.keys(catalog).length} cadastrados localmente`; $('#metric-episode-change').textContent = `${episodeCount ? 'Vídeos disponíveis' : 'Nenhum vídeo cadastrado'}`; $('#metric-user-change').textContent = 'Requer backend/analytics'; $('#metric-view-change').textContent = `${recent.length} plays nos últimos 30 dias`; const points = Array.from({ length: 30 }, (_, index) => { const day = new Date(Date.now() - (29 - index) * 24 * 60 * 60 * 1000); day.setHours(0, 0, 0, 0); return recent.filter(event => { const eventDay = new Date(event.at); eventDay.setHours(0, 0, 0, 0); return eventDay.getTime() === day.getTime(); }).length; }); const max = Math.max(1, ...points); $('#audience-line').setAttribute('points', points.map((value, index) => `${(index / 29) * 600},${160 - (value / max) * 140}`).join(' ')); $('#audience-empty').hidden = recent.length > 0; const list = $('#activity-list'); if (list) list.innerHTML = events.slice(-4).reverse().map(event => `<div class="activity-item"><div class="activity-avatar"></div><div>Play registrado<span>MAL ${escapeHtml(event.animeId)} · Episódio ${escapeHtml(event.episode)} · ${new Date(event.at).toLocaleString('pt-BR')}</span></div></div>`).join('') || '<div class="activity-item"><div class="activity-avatar"></div><div>Nenhuma atividade local<span>Abra um anime e inicie um episódio para registrar um play</span></div></div>'; }
updateAdminDashboard();
let radarRefreshes = 0; const radarTimer = setInterval(() => { refreshRadarWithCustomAnime(); radarRefreshes += 1; if (radarRefreshes > 20) clearInterval(radarTimer); }, 1000);
window.addEventListener('storage', event => { if (event.key === 'kage-catalog' || event.key === 'kage-videos') { refreshRadarWithCustomAnime(); renderPersonalSections(); } });
