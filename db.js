(function initKageDatabase() {
  const config = window.KAGE_CONFIG || {};
  const configured = Boolean(config.url && config.anonKey && !config.url.includes('SEU-PROJETO') && !config.anonKey.includes('SUA_CHAVE'));
  const client = configured && window.supabase ? window.supabase.createClient(config.url, config.anonKey) : null;

  async function restCatalogo() {
    if (!configured) return [];
    const response = await fetch(`${config.url}/rest/v1/series?select=*,episodios(*)&order=criado_em.desc`, {
      headers: { apikey: config.anonKey, Authorization: `Bearer ${config.anonKey}` }
    });
    if (!response.ok) throw new Error(`Supabase REST ${response.status}`);
    const data = await response.json();
    return (data || []).map(series => ({ ...series, episodios: (series.episodios || []).sort((a, b) => a.numero - b.numero) }));
  }

  function paraEmbed(url) {
    const value = String(url || '').trim();
    const yt = value.match(/(?:youtube\.com\/(?:watch\?v=|embed\/)|youtu\.be\/)([\w-]{11})/i);
    if (yt) return `https://www.youtube-nocookie.com/embed/${yt[1]}?rel=0&modestbranding=1`;
    const vm = value.match(/vimeo\.com\/(?:video\/)?(\d+)/i);
    if (vm) return `https://player.vimeo.com/video/${vm[1]}`;
    return null;
  }

  async function listarCatalogo() {
    if (!client) return restCatalogo();
    const { data, error } = await client.from('series').select('*, episodios(*)').order('criado_em', { ascending: false });
    if (error) throw error;
    return (data || []).map(series => ({ ...series, episodios: (series.episodios || []).sort((a, b) => a.numero - b.numero) }));
  }

  async function entrar(email, senha) {
    if (!client) throw new Error('Supabase ainda não foi configurado.');
    const { error } = await client.auth.signInWithPassword({ email, password: senha });
    if (error) throw error;
  }

  async function sair() { if (client) await client.auth.signOut(); }
  async function estaLogado() { if (!client) return false; const { data } = await client.auth.getSession(); return Boolean(data.session); }
  async function salvarSerie(payload) { const { data, error } = await client.from('series').insert(payload).select().single(); if (error) throw error; return data; }
  async function salvarEpisodio(payload) { if (!paraEmbed(payload.video_url)) throw new Error('Use um link do YouTube ou Vimeo.'); const { data, error } = await client.from('episodios').insert(payload).select().single(); if (error) throw error; return data; }
  async function atualizarSerie(id, payload) { if (!client) throw new Error('O Supabase Auth precisa estar carregado para editar.'); const { data, error } = await client.from('series').update(payload).eq('id', id).select().single(); if (error) throw error; return data; }
  async function atualizarEpisodio(id, payload) { if (!client) throw new Error('O Supabase Auth precisa estar carregado para editar.'); if (!paraEmbed(payload.video_url)) throw new Error('Use um link do YouTube ou Vimeo.'); const { data, error } = await client.from('episodios').update(payload).eq('id', id).select().single(); if (error) throw error; return data; }
  async function removerSerie(id) { const { error } = await client.from('series').delete().eq('id', id); if (error) throw error; }
  async function removerEpisodio(id) { const { error } = await client.from('episodios').delete().eq('id', id); if (error) throw error; }

  window.kageDB = { client, configured, paraEmbed, listarCatalogo, entrar, sair, estaLogado, salvarSerie, salvarEpisodio, atualizarSerie, atualizarEpisodio, removerSerie, removerEpisodio };
})();
