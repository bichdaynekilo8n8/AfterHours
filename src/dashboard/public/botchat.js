'use strict';

window.AfterHoursBotChat = (() => {
  const MAX_RENDERED = 150;
  const fileLimit = 2 * 1024 * 1024;
  const formatDate = new Intl.DateTimeFormat('vi', {dateStyle: 'short', timeStyle: 'short'});
  let mounted;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function button(text, className = 'ghost') {
    const node = el('button', className, text);
    node.type = 'button';
    return node;
  }

  function safeLink(url) {
    try {
      const link = new URL(url);
      if (link.protocol === 'https:' && !link.username && !link.password) return link.href;
    } catch {}
    return null;
  }

  function link(url, title) {
    const href = safeLink(url);
    if (!href) return el('span', '', title);
    const node = el('a', '', title);
    node.href = href;
    node.target = '_blank';
    node.rel = 'noopener noreferrer';
    return node;
  }

  function image(url, alt, className) {
    const node = el('img', className);
    const src = safeLink(url);
    if (src) node.src = src;
    node.alt = alt;
    node.loading = 'lazy';
    node.referrerPolicy = 'no-referrer';
    return node;
  }

  function markdown(parent, value, mentions = {}, channelNames = new Map(), depth = 0) {
    const tokens = /```[^\n`]*\n([\s\S]*?)```|`([^`\n]+)`|\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)|<(a?):([\w]+):(\d{17,22})>|<(@[!&]?|#)(\d{17,22})>|(\*\*|__|~~|\*|_)([^\n]+?)\10/g;
    let end = 0;
    for (const match of (value || '').matchAll(tokens)) {
      parent.append(document.createTextNode(value.slice(end, match.index)));
      const [token, block, code, title, url, animated, emoji, emojiId, sign, id, mark, formatted] = match;
      if (block !== undefined) parent.append(el('pre', 'bc-code', block));
      else if (code) parent.append(el('code', 'bc-code', code));
      else if (url) parent.append(link(url, title));
      else if (emoji) parent.append(image(`https://cdn.discordapp.com/emojis/${emojiId}.${animated ? 'gif' : 'webp'}?size=32`, `:${emoji}:`, 'bc-emoji'));
      else if (sign) {
        const name = sign === '#' ? channelNames.get(id) : sign === '@&' ? mentions.roles?.[id] : mentions.users?.[id];
        parent.append(el('span', 'bc-mention', `${sign === '#' ? '#' : '@'}${name || id}`));
      } else {
        const node = el({'**': 'strong', '__': 'u', '~~': 's', '*': 'em', '_': 'em'}[mark]);
        if (depth < 2) markdown(node, formatted, mentions, channelNames, depth + 1);
        else node.textContent = formatted;
        parent.append(node);
      }
      end = match.index + token.length;
    }
    parent.append(document.createTextNode((value || '').slice(end)));
  }

  function embedCard(embed) {
    const node = el('div', 'bc-embed');
    if (embed.author) node.append(el('small', '', embed.author));
    if (embed.title) node.append(embed.url ? link(embed.url, embed.title) : el('strong', '', embed.title));
    if (embed.description) { const desc = el('div', 'bc-text'); markdown(desc, embed.description); node.append(desc); }
    if (embed.thumbnail) node.append(image(embed.thumbnail, '', 'bc-thumbnail'));
    if (embed.image) node.append(image(embed.image, 'Ảnh Embed', 'bc-preview-image'));
    for (const field of embed.fields || []) {
      const part = el('div', field.inline ? 'bc-embed-inline' : 'bc-embed-field');
      part.append(el('strong', '', field.name));
      const value = el('div', 'bc-text'); markdown(value, field.value); part.append(value);
      node.append(part);
    }
    if (embed.footer) node.append(el('small', '', embed.footer));
    if (embed.color && /^#[a-f\d]{6}$/i.test(embed.color)) {
      const color = el('input', 'bc-color'); color.type = 'color'; color.value = embed.color; color.disabled = true;
      color.setAttribute('aria-label', 'Màu Embed'); node.append(color);
    }
    return node;
  }

  function fileData(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Không đọc được tệp đã chọn.'));
      reader.onload = () => resolve({name: file.name, data: reader.result.split(',', 2)[1]});
      reader.readAsDataURL(file);
    });
  }

  function requestKey() {
    return `${Date.now()}:${crypto.randomUUID()}`;
  }

  async function mount(container, csrf) {
    unmount();
    const lifetime = new AbortController();
    const root = el('div', 'bc');
    container.replaceChildren(root);
    const toolbar = el('div', 'bc-toolbar');
    const guilds = el('select'); guilds.setAttribute('aria-label', 'Server');
    const channels = el('select'); channels.setAttribute('aria-label', 'Kênh văn bản');
    const roles = button('Phân quyền'); roles.hidden = true;
    const jump = button('Tin mới nhất'); jump.hidden = true;
    const connection = el('span', 'bc-connection', 'Đang kết nối…'); connection.setAttribute('role', 'status');
    toolbar.append(guilds, channels, roles, jump, connection);
    const rolePanel = el('form', 'bc-role-panel'); rolePanel.hidden = true;
    const timeline = el('div', 'bc-timeline'); timeline.setAttribute('aria-label', 'Lịch sử tin nhắn');
    timeline.tabIndex = 0;
    const older = button('Tải tin nhắn cũ'); older.hidden = true;
    const empty = el('p', 'bc-empty', 'Chọn một kênh để đọc tin nhắn.');
    const history = el('div', 'bc-history');
    timeline.append(older, empty, history);
    const composer = el('form', 'bc-composer');
    const target = el('div', 'bc-target'); target.hidden = true;
    const textarea = el('textarea'); textarea.rows = 2; textarea.maxLength = 2000;
    textarea.placeholder = 'Nhắn dưới danh nghĩa After Hours Bot'; textarea.setAttribute('aria-label', 'Nội dung tin nhắn');
    const embedFields = el('div', 'bc-embed-fields'); embedFields.hidden = true;
    const fields = {};
    for (const [name, label, max] of [['title','Tiêu đề',256],['description','Mô tả',4096],['footer','Chân trang',2048],['url','Liên kết HTTPS',2048],['color','Màu HEX',7]]) {
      const field = fields[name] = el(name === 'description' ? 'textarea' : 'input');
      field.placeholder = label; field.setAttribute('aria-label', label); field.maxLength = max;
      embedFields.append(field);
    }
    const customFields = el('div', 'bc-custom-fields');
    const addField = button('Thêm trường Embed');
    const preview = el('div', 'bc-preview'); embedFields.append(customFields, addField, preview);
    const actions = el('div', 'bc-compose-actions');
    const files = el('input'); files.type = 'file'; files.multiple = true;
    files.accept = '.png,.jpg,.jpeg,.gif,.webp,.txt'; files.setAttribute('aria-label', 'Tệp đính kèm');
    const embed = button('Embed'); embed.setAttribute('aria-pressed', 'false');
    const mentionPicker = el('select'); mentionPicker.setAttribute('aria-label', 'Chèn mention');
    const explicit = el('label', 'bc-mention-toggle');
    const mention = el('input'); mention.type = 'checkbox';
    explicit.append(mention, document.createTextNode('Cho phép ping role, @here, @everyone'));
    const send = button('Gửi', 'btn bc-send'); send.type = 'submit';
    actions.append(files, embed, mentionPicker, explicit, send);
    const feedback = el('p', 'bc-feedback'); feedback.setAttribute('role', 'status');
    composer.append(target, textarea, embedFields, actions, feedback);
    root.append(toolbar, rolePanel, timeline, composer);

    let room;
    let guildRequest;
    let guildList = [];
    let channelList = [];
    let canReadContent = false;
    let messageMap = new Map();
    let nodes = new Map();
    let cursor = null;
    let mode = 'send';
    let targetMessage;
    let sending = false;
    let draftKey;
    const deletes = new Map();

    const tell = (message, error = false) => { feedback.textContent = message; feedback.classList.toggle('bc-error', error); };
    const status = (message, state = '') => { connection.textContent = message; connection.dataset.state = state; };
    const option = (item, prefix = '') => { const node = el('option', '', `${prefix}${item.name}`); node.value = item.id; return node; };

    async function api(endpoint, {query, body, key, signal = lifetime.signal} = {}) {
      const search = query ? `?${new URLSearchParams(query)}` : '';
      let response;
      try {
        response = await fetch(`/api/botchat/${endpoint}${search}`, {
          cache: 'no-store', signal, method: body ? 'POST' : 'GET',
          headers: body ? {'Content-Type': 'application/json', 'X-CSRF-Token': csrf, 'X-Idempotency-Key': key || ''} : {},
          body: body ? JSON.stringify(body) : undefined
        });
      } catch (error) {
        if (signal.aborted) throw error;
        throw new Error(body ? 'Mất kết nối. Giữ nguyên nội dung khi thử lại để tránh gửi trùng.' : 'Mất kết nối với Dashboard.');
      }
      const data = await response.json().catch(() => { throw Object.assign(new Error('Dashboard không trả về dữ liệu Bot Chat.'), {status: response.status}); });
      if (!response.ok) throw Object.assign(new Error(data.error || 'Bot Chat không phản hồi.'), {status: response.status, code: data.code});
      return data;
    }

    function releaseRoom() {
      room?.stream?.close();
      clearTimeout(room?.retry);
      room?.abort.abort();
      room = null;
    }

    function close() {
      releaseRoom();
      guildRequest?.abort();
      lifetime.abort();
      window.removeEventListener('pagehide', close);
    }

    mounted = close;
    window.addEventListener('pagehide', close);

    function permissions() {
      const channel = room?.channel;
      const composing = !sending && channel?.send;
      textarea.disabled = !composing;
      send.disabled = !composing;
      files.disabled = !composing || !channel.attach || mode === 'edit';
      embed.disabled = !composing || !channel.embed || ['reply', 'edit'].includes(mode);
      mentionPicker.disabled = !composing;
      mention.disabled = !composing || !channel.mentions;
      embedFields.querySelectorAll('input:not(.bc-color),textarea').forEach(field => { field.disabled = !composing; });
      addField.disabled = !composing || customFields.childElementCount >= 25;
    }

    function embedDraft() {
      const values = Object.fromEntries(Object.entries(fields).filter(([, field]) => field.value).map(([name, field]) => [name, field.value]));
      values.fields = [...customFields.children].map(row => ({name: row.children[0].value, value: row.children[1].value}));
      return values;
    }

    function updatePreview() {
      draftKey = undefined;
      if (mode === 'embed') preview.replaceChildren(embedCard(embedDraft()));
    }

    function updateMentionPicker() {
      mentionPicker.replaceChildren(option({id: '', name: 'Chèn mention'}));
      if (!room?.channel) return;
      for (const [channelId, name] of room.names) mentionPicker.append(option({id: `<#${channelId}>`, name}, '# '));
      const authors = new Map();
      const knownRoles = new Map();
      for (const {author} of messageMap.values()) {
        if (author.id) authors.set(author.id, author.name);
        for (const role of author.roles) knownRoles.set(role.id, role.name);
      }
      for (const [id, name] of authors) mentionPicker.append(option({id: `<@${id}>`, name}, '@ '));
      if (room.channel.mentions) {
        for (const [id, name] of [...knownRoles].slice(0, 100)) mentionPicker.append(option({id: `<@&${id}>`, name}, '@ Role · '));
      }
    }

    function setMode(next, message) {
      if (sending) return;
      mode = next;
      targetMessage = message;
      draftKey = undefined;
      target.hidden = !message;
      target.replaceChildren();
      if (message) {
        const cancel = button('Hủy');
        cancel.addEventListener('click', () => { if (mode === 'edit' && !sending) textarea.value = ''; setMode('send'); });
        target.append(el('span', '', next === 'edit' ? 'Sửa tin của bot' : `Trả lời ${message.author.name}`), cancel);
      }
      if (next === 'edit') { textarea.value = message.content; files.value = ''; }
      embedFields.hidden = mode !== 'embed';
      embed.setAttribute('aria-pressed', String(mode === 'embed'));
      send.textContent = next === 'edit' ? 'Lưu sửa' : 'Gửi';
      permissions();
    }

    function clearDraft() {
      textarea.value = '';
      files.value = '';
      mention.checked = false;
      for (const field of Object.values(fields)) field.value = '';
      customFields.replaceChildren();
      preview.replaceChildren();
      setMode('send');
    }

    function messageNode(message) {
      const row = el('article', 'bc-message');
      const author = message.author;
      row.dataset.messageId = message.id;
      const avatar = author.avatar ? image(author.avatar, '', 'bc-avatar') : el('span', 'bc-avatar bc-avatar-fallback', author.name.slice(0, 1));
      const body = el('div', 'bc-message-body');
      const meta = el('div', 'bc-message-meta');
      meta.append(el('strong', '', author.name));
      if (author.bot) meta.append(el('span', 'bc-role', 'APP'));
      if (Number.isFinite(message.createdAt)) {
        const time = el('time', '', formatDate.format(message.createdAt));
        time.dateTime = new Date(message.createdAt).toISOString(); meta.append(time);
      }
      if (message.editedAt) meta.append(el('span', 'bc-edited', 'đã sửa'));
      body.append(meta);
      if (author.roles.length) {
        const tags = el('div', 'bc-roles');
        for (const role of author.roles) tags.append(el('span', 'bc-role', role.name));
        body.append(tags);
      }
      if (message.reply) {
        const original = messageMap.get(message.reply.id);
        const quote = button(original ? `↳ ${original.author.name}: ${original.content.slice(0, 100) || 'Tệp hoặc Embed'}` : `↳ Tin nhắn ${message.reply.id}`, 'bc-reply');
        quote.addEventListener('click', () => {
          const quoted = nodes.get(message.reply.id);
          if (quoted) quoted.scrollIntoView({block: 'center'});
          else {
            const {query} = room;
            const url = `https://discord.com/channels/${query.guildId}/${query.channelId}/${message.reply.id}`;
            quote.replaceWith(link(url, 'Mở tin nhắn gốc trên Discord'));
          }
        });
        body.append(quote);
      }
      if (message.content) {
        const content = el('div', 'bc-text');
        markdown(content, message.content, message.mentions, room.names);
        body.append(content);
      }
      for (const item of message.embeds) body.append(embedCard(item));
      if (message.attachments.length) {
        const attachments = el('div', 'bc-attachments');
        for (const item of message.attachments) {
          const anchor = link(item.url, `↓ ${item.name} · ${Math.ceil(item.size / 1024)} KB`);
          if (item.image) anchor.prepend(image(item.url, item.name, 'bc-preview-image'));
          attachments.append(anchor);
        }
        body.append(attachments);
      }
      const controls = el('div', 'bc-message-actions');
      if (room.channel.send) {
        const reply = button('Trả lời'); reply.addEventListener('click', () => { setMode('reply', message); textarea.focus(); });
        controls.append(reply);
      }
      if (message.owned && room.channel.edit) {
        if (room.channel.send) {
          const edit = button('Sửa'); edit.addEventListener('click', () => { setMode('edit', message); textarea.focus(); });
          controls.append(edit);
        }
        const remove = button('Xóa'); remove.addEventListener('click', () => void removeMessage(message, remove));
        controls.append(remove);
      }
      body.append(controls);
      row.append(avatar, body);
      return row;
    }

    function remove(id) {
      nodes.get(id)?.remove(); nodes.delete(id); messageMap.delete(id); deletes.delete(id);
    }

    function refreshQuotes(changed) {
      for (const [id, message] of messageMap) {
        if (message.reply && changed.has(message.reply.id) && !changed.has(id)) {
          const node = messageNode(message); nodes.get(id).replaceWith(node); nodes.set(id, node);
        }
      }
    }

    function merge(messages, {replace = false, before = false, removed = []} = {}) {
      const bottom = timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 90;
      const anchorId = before ? history.firstElementChild?.dataset.messageId : null;
      const anchorTop = nodes.get(anchorId)?.getBoundingClientRect().top;
      if (replace) {
        history.replaceChildren(); messageMap = new Map(); nodes = new Map();
        if (room) room.archived = false;
      }
      for (const id of removed) remove(id);
      for (const message of messages) messageMap.set(message.id, message);
      const order = [...messageMap.keys()].sort((a, b) => BigInt(a) < BigInt(b) ? -1 : 1);
      const changed = new Set([...removed, ...messages.map(item => item.id)]);
      for (let index = order.length - 1; index >= 0; index--) {
        const id = order[index];
        if (nodes.has(id) && !changed.has(id)) continue;
        const node = messageNode(messageMap.get(id));
        if (nodes.has(id)) nodes.get(id).replaceWith(node);
        else history.insertBefore(node, nodes.get(order[index + 1]) || null);
        nodes.set(id, node);
      }
      const excess = Math.max(0, order.length - MAX_RENDERED);
      const drop = before ? order.slice(order.length - excess) : order.slice(0, excess);
      for (const id of drop) { remove(id); changed.add(id); }
      refreshQuotes(changed);
      if (drop.length && before) room.archived = true;
      else if (drop.length) cursor = order[drop.length];
      jump.hidden = !room?.archived;
      older.hidden = !cursor;
      empty.hidden = !!messageMap.size;
      empty.textContent = 'Kênh chưa có tin nhắn.';
      if (before && anchorTop !== undefined) timeline.scrollTop += nodes.get(anchorId).getBoundingClientRect().top - anchorTop;
      else if (!before && (bottom || replace)) timeline.scrollTop = timeline.scrollHeight;
      updateMentionPicker();
    }

    async function latest(current) {
      const data = await api('messages', {query: current.query, signal: current.abort.signal});
      if (room !== current) return;
      cursor = data.nextBefore;
      merge(data.messages, {replace: true});
    }

    function enqueue(current, work) {
      if (current.queued >= 4) { current.resync = true; return; }
      current.queued++;
      current.updates = current.updates.then(async () => {
        if (room === current && !current.halted) await work();
      }).catch(error => {
        if (room !== current) return;
        tell(error.message, true);
        if ([401, 403, 404, 409].includes(error.status)) {
          current.stream?.close(); clearTimeout(current.retry); current.halted = true;
          merge([], {replace: true}); cursor = null; older.hidden = true;
          current.channel = null; permissions(); status('Không có quyền hoặc kênh không khả dụng', 'offline');
        }
      }).finally(() => {
        current.queued--;
        if (room === current && !current.halted && current.queued === 0 && current.resync) {
          current.resync = false;
          enqueue(current, () => latest(current));
        }
      });
    }

    function connect(current) {
      if (room !== current || current.halted) return;
      const stream = new EventSource(`/api/botchat/events?${new URLSearchParams(current.query)}`);
      current.stream = stream;
      status(current.connected ? 'Đang kết nối lại…' : 'Đang kết nối…', 'offline');
      stream.addEventListener('ready', () => {
        if (room !== current || current.stream !== stream) return;
        status('Trực tuyến', 'online');
        current.connected = true;
        current.delay = 2000;
        enqueue(current, () => latest(current));
      });
      stream.addEventListener('superseded', () => {
        if (room !== current || current.stream !== stream) return;
        current.halted = true; stream.close(); status('Bot Chat đang mở ở thẻ khác', 'offline');
      });
      stream.addEventListener('reset', () => enqueue(current, () => latest(current)));
      stream.addEventListener('changes', event => {
        const changes = JSON.parse(event.data);
        enqueue(current, async () => {
          const removed = changes.filter(item => item.action === 'delete').map(item => item.id);
          const first = history.firstElementChild?.dataset.messageId;
          const refresh = changes.filter(item => item.action === 'upsert' && (current.archived ? messageMap.has(item.id) : !first || BigInt(item.id) >= BigInt(first)));
          if (refresh.length > 6) { await latest(current); return; }
          const result = refresh.length ? await api('messages', {query: {...current.query, messageIds: refresh.map(item => item.id).join(',')},
            signal: current.abort.signal}) : {messages: [], missing: []};
          if (room === current) merge(result.messages, {removed: [...removed, ...result.missing]});
        });
      });
      stream.onerror = () => {
        stream.close();
        if (room !== current || current.stream !== stream || current.halted) return;
        status('Mất kết nối · đang thử lại', 'offline');
        current.retry = setTimeout(() => {
          if (room !== current || current.halted) return;
          enqueue(current, async () => {
            try { await latest(current); }
            catch (error) { if ([401, 403, 404, 409].includes(error.status)) throw error; }
            connect(current);
          });
        }, current.delay);
        current.delay = Math.min(current.delay * 2, 15000);
      };
    }

    function selectChannel(contentAvailable = canReadContent) {
      releaseRoom();
      sending = false;
      clearDraft(); deletes.clear(); tell(''); cursor = null;
      merge([], {replace: true});
      const channel = channelList.find(item => item.id === channels.value);
      if (!channel) { status('Chưa chọn kênh'); empty.textContent = 'Không có kênh văn bản được phép truy cập.'; return; }
      empty.textContent = 'Đang tải tin nhắn…';
      const current = room = {channel, query: {guildId: guilds.value, channelId: channel.id}, abort: new AbortController(),
        names: new Map(channelList.map(item => [item.id, item.name])), updates: Promise.resolve(), queued: 0, delay: 2000};
      permissions();
      if (contentAvailable && channel.read !== false) connect(current);
      else {
        current.halted = true;
        status('Lịch sử không khả dụng', 'offline');
        empty.textContent = contentAvailable ? 'Cả bạn và bot cần quyền Read Message History trong kênh.' :
          'Bật Message Content Intent trong Discord Developer Portal → Bot rồi khởi động lại.';
      }
    }

    async function selectGuild() {
      releaseRoom(); guildRequest?.abort(); rolePanel.hidden = true;
      const controller = guildRequest = new AbortController();
      channelList = []; canReadContent = false; channels.replaceChildren(); selectChannel();
      const guildId = guilds.value;
      roles.hidden = !guildList.find(item => item.id === guildId)?.configure;
      try {
        const data = await api('channels', {query: {guildId}, signal: controller.signal});
        if (controller.signal.aborted) return;
        channelList = data.channels;
        const groups = new Map(data.categories.map(category => {
          const group = el('optgroup'); group.label = category.name; return [category.id, group];
        }));
        for (const item of channelList) (groups.get(item.parentId) || channels).append(option(item, '# '));
        for (const group of groups.values()) channels.append(group);
        canReadContent = data.contentAvailable;
        selectChannel();
      } catch (error) { if (!controller.signal.aborted) tell(error.message, true); }
    }

    async function showRoles() {
      if (!rolePanel.hidden) { rolePanel.hidden = true; return; }
      const guildId = guilds.value;
      const signal = guildRequest.signal;
      try {
        const data = await api('role', {query: {guildId}, signal});
        if (signal.aborted) return;
        const select = el('select'); select.setAttribute('aria-label', 'Vai trò được cấp Bot Chat');
        select.append(option({id: '', name: 'Chỉ chủ server và Administrator'}), ...data.roles.map(item => option(item)));
        if (data.roles.some(item => item.id === data.roleId)) select.value = data.roleId;
        const save = button('Lưu quyền'); save.type = 'submit';
        rolePanel.replaceChildren(select, save); rolePanel.hidden = false;
        rolePanel.onsubmit = async event => {
          event.preventDefault(); save.disabled = true;
          try {
            await api('role', {query: {guildId}, body: {roleId: select.value}, signal});
            if (!signal.aborted) { rolePanel.hidden = true; tell('Đã lưu quyền Bot Chat.'); }
          } catch (error) { if (!signal.aborted) tell(error.message, true); }
          finally { save.disabled = false; }
        };
      } catch (error) { if (!signal.aborted) tell(error.message, true); }
    }

    async function more() {
      const current = room;
      if (!current || current.halted || current.loading || !cursor) return;
      current.loading = true; older.disabled = true;
      const before = cursor;
      try {
        const data = await api('messages', {query: {...current.query, before}, signal: current.abort.signal});
        if (room === current && before === cursor) { cursor = data.nextBefore; merge(data.messages, {before: true}); }
      } catch (error) { if (room === current) tell(error.message, true); }
      finally { current.loading = false; if (room === current) older.disabled = false; }
    }

    async function removeMessage(message, control) {
      if (control.disabled || !window.confirm('Xóa tin nhắn này của After Hours Bot?')) return;
      const current = room;
      const key = deletes.get(message.id) || requestKey(); deletes.set(message.id, key);
      control.disabled = true; tell('Đang xóa…');
      try {
        await api('delete', {query: current.query, body: {messageId: message.id}, key, signal: current.abort.signal});
        if (room === current) { merge([], {removed: [message.id]}); tell('Đã xóa tin nhắn.'); }
      } catch (error) { if (room === current) tell(error.message, true); }
      finally { control.disabled = false; }
    }

    async function submit(event) {
      event.preventDefault();
      const current = room;
      if (sending || !current?.channel?.send) return;
      const selected = files.disabled ? [] : [...files.files];
      if (selected.length > 2 || selected.some(file => !file.size || file.size > fileLimit)) return tell('Chọn tối đa 2 tệp, mỗi tệp không quá 2 MiB.', true);
      const body = {content: textarea.value, allowMentions: mention.checked && !mention.disabled};
      const endpoint = mode;
      if (targetMessage) body.messageId = targetMessage.id;
      if (mode === 'embed') body.embed = embedDraft();
      if (!body.content.trim() && !selected.length && !body.embed) return tell('Hãy nhập nội dung hoặc chọn tệp.', true);
      if (!draftKey) draftKey = requestKey();
      const key = draftKey;
      sending = true; permissions(); tell('Đang gửi đến Discord…');
      try {
        if (selected.length) body.files = await Promise.all(selected.map(fileData));
        const result = await api(endpoint, {query: current.query, body, key, signal: current.abort.signal});
        if (room !== current) return;
        sending = false; clearDraft(); tell(endpoint === 'edit' ? 'Đã lưu chỉnh sửa.' : 'Discord đã xác nhận tin nhắn.');
        if (current.stream?.readyState !== EventSource.OPEN) enqueue(current, async () => {
          const data = await api('messages', {query: {...current.query, messageId: result.id}, signal: current.abort.signal});
          if (room === current) merge([data.message]);
        });
      } catch (error) { if (room === current) tell(error.message, true); }
      finally { if (room === current) { sending = false; permissions(); } }
    }

    guilds.addEventListener('change', () => void selectGuild());
    channels.addEventListener('change', () => selectChannel(canReadContent));
    roles.addEventListener('click', () => void showRoles());
    older.addEventListener('click', () => void more());
    jump.addEventListener('click', () => { if (room) { const current = room; enqueue(current, () => latest(current)); } });
    timeline.addEventListener('scroll', () => { if (timeline.scrollTop < 65) void more(); }, {passive: true});
    embed.addEventListener('click', () => { setMode(mode === 'embed' ? 'send' : 'embed'); updatePreview(); });
    addField.addEventListener('click', () => {
      if (customFields.childElementCount >= 25) return;
      const row = el('div');
      const name = el('input'); name.placeholder = 'Tên trường'; name.setAttribute('aria-label', 'Tên trường'); name.maxLength = 256;
      const value = el('input'); value.placeholder = 'Giá trị'; value.setAttribute('aria-label', 'Giá trị trường'); value.maxLength = 1024;
      const remove = button('Bỏ trường');
      remove.addEventListener('click', () => { row.remove(); permissions(); updatePreview(); });
      row.append(name, value, remove); customFields.append(row); permissions(); updatePreview(); name.focus();
    });
    mentionPicker.addEventListener('change', () => {
      if (!mentionPicker.value) return;
      textarea.setRangeText(`${mentionPicker.value} `, textarea.selectionStart, textarea.selectionEnd, 'end');
      mentionPicker.value = ''; textarea.focus(); updatePreview();
    });
    composer.addEventListener('input', updatePreview);
    composer.addEventListener('submit', event => void submit(event));
    textarea.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); composer.requestSubmit(); }
    });
    permissions();
    try {
      guildList = (await api('guilds')).guilds;
      if (lifetime.signal.aborted) return;
      guilds.append(...guildList.map(item => option(item)));
      if (guildList.length) await selectGuild();
      else status('Tài khoản không có server Bot Chat', 'offline');
    } catch (error) { if (!lifetime.signal.aborted) throw error; }
  }

  function unmount() { mounted?.(); mounted = undefined; }
  return {mount, unmount};
})();
