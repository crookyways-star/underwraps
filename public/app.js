const $ = (s, root = document) => root.querySelector(s);
const main = $('#main'),
  dialog = $('#dialog');
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        char
      ],
  );
const paths = {
  lock: '<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8-8m-2 2 3 3m-6 0 2 2"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  right: '<path d="m9 5 7 7-7 7"/>',
  left: '<path d="m14 5-7 7 7 7"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 4.5 1.5c-.7.9-2 1.2-2 2.7m0 3h.01"/>',
  shield:
    '<path d="m12 3 8 3v6c0 5-5 8-8 10-3-2-8-5-8-10V6z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  gift: '<path d="M3 9h18v5H3zM5 14v7h14v-7M12 9v12"/><path d="M12 9C5 10 4 5 6 4s5-1 6 5Zm0 0c7 1 8-4 6-5s-5-1-6 5Z"/>',
  list: '<rect x="5" y="2.5" width="14" height="19" rx="3"/><path d="M9 8h6m-6 4h6m-6 4h4"/>',
  people:
    '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2m1-15a3 3 0 0 1 0 6m2 3c2 1 3 2 3 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  external: '<path d="M13 4h7v7m0-7L10 14m0-8H5v14h14v-5"/>',
};
const icon = (name) =>
  '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24">' +
  paths[name] +
  '</svg>';
let profile,
  csrf,
  invite = '',
  viewVersion = 0,
  selecting = false;
const selected = new Set();
let toastTimer;
let activeList;
const screens = new Map();
const freshnessMs = 15000;
let visibleScreen;

// Keep data in this signed-in page only. Share in-flight reads between tabs.
function screenFor(key) {
  if (!screens.has(key))
    screens.set(key, { base: key, scroll: 0, updated: 0, revision: 0 });
  return screens.get(key);
}
function loadScreen(screen) {
  if (screen.loading) return screen.loading;
  const revision = screen.revision;
  const action =
    screen.base === 'lists'
      ? 'people'
      : screen.base === 'wishlist'
        ? 'own'
        : 'list';
  const args = action === 'list' ? { id: screen.base.slice(6) } : {};
  screen.loading = request(action, args)
    .then((result) => {
      if (revision !== screen.revision || screens.get(screen.base) !== screen)
        return false;
      if (
        screen.result &&
        result.items?.some((item) => pendingReservations.has(item.id))
      )
        return false;
      screen.updated = Date.now();
      const old = screen.result;
      if (old && JSON.stringify(old) === JSON.stringify(result)) return false;
      screen.result = result;
      return true;
    })
    .finally(() => {
      screen.loading = null;
    });
  return screen.loading;
}
function refreshScreen(screen) {
  if (
    !screen?.result ||
    Date.now() - screen.updated < freshnessMs ||
    screen.loading
  )
    return;
  loadScreen(screen)
    .then((changed) => {
      if (!changed || visibleScreen !== screen || selecting || dialog.open)
        return;
      const scroll = window.scrollY;
      render();
      window.scrollTo(0, scroll);
    })
    .catch((err) => {
      if (profile && visibleScreen === screen) toast(err.message);
    });
}
const pendingReservations = new Set();
function toast(text) {
  $('#notice').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('#notice').textContent = ''), 3800);
}
async function request(action, fields = {}) {
  const session = csrf;
  const opts = action
    ? {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf || '',
        },
        body: JSON.stringify({ action, ...fields }),
      }
    : {};
  let response, data;
  try {
    response = await fetch('/api/exchange', {
      ...opts,
      cache: 'no-store',
      credentials: 'same-origin',
    });
    data = await response.json();
  } catch {
    throw new Error('Connection interrupted. Please try again.');
  }
  if (!response.ok) {
    if (
      response.status === 401 &&
      profile &&
      session === csrf &&
      action !== 'login'
    )
      signedOut();
    const error = new Error(data.error || 'Please try again.');
    error.status = response.status;
    throw error;
  }
  if (session === csrf && (action === 'add' || action === 'delete')) {
    screens.delete('wishlist');
    if (activeList?.base === 'wishlist') activeList = null;
    if (visibleScreen?.base === 'wishlist') visibleScreen = null;
  }
  return data;
}
function signedOut() {
  activeList = null;
  screens.clear();
  visibleScreen = null;
  pendingReservations.clear();
  profile = csrf = null;
  invite = '';
  viewVersion++;
  if (dialog.open) dialog.close();
  history.replaceState(null, '', location.pathname);
  $('#navigation').replaceChildren();
  $('.top').hidden = true;
  login();
}
function modal(title, content) {
  if (dialog.open) dialog.close();
  dialog.innerHTML =
    '<div class="toolbar"><h2 id="dialog-title">' +
    esc(title) +
    '</h2><button class="iconbtn" aria-label="Close">' +
    icon('x') +
    '</button></div>' +
    content;
  dialog.setAttribute('aria-labelledby', 'dialog-title');
  $('.iconbtn', dialog).onclick = () => dialog.close();
  dialog.showModal();
}
function login(register = false) {
  const codeForm =
    '<div class="digits"><input id="code" aria-label="Four-digit access code" name="code" type="password" autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required>' +
    Array.from(
      { length: 4 },
      (_, i) =>
        '<span aria-hidden="true" class="digit' +
        (i === 0 ? ' current' : '') +
        '"></span>',
    ).join('') +
    '</div>';
  const profileForm =
    '<label class="formfield">Your name<input type="text" name="display_name" autocomplete="given-name" maxlength="40" required></label><fieldset><legend>Profile emoji</legend><div class="emojis">' +
    ['🎁', '🎄', '🦊', '🐻', '❄️', '🌟', '🐧', '🍒']
      .map(
        (e, i) =>
          '<label><input type="radio" name="emoji" value="' +
          e +
          '" aria-label="' +
          e +
          '" ' +
          (!i ? 'checked' : '') +
          '><span>' +
          e +
          '</span></label>',
      )
      .join('') +
    '</div></fieldset>';
  main.className = 'loginwrap';
  main.innerHTML =
    '<header class="welcomehead">' +
    icon('gift') +
    '<div class="wordmark">underwraps.</div><div class="eyebrow">Christmas 2026</div></header><section class="auth"><h1>' +
    (register ? 'Your profile.' : 'Welcome.') +
    '</h1><p class="sub">' +
    (register
      ? 'Choose your name and profile emoji.'
      : 'Enter your personal access code to open your wishlist.') +
    '</p><form>' +
    (register ? profileForm : codeForm) +
    '<p role="alert" class="error"></p><button class="primary">' +
    (register ? 'Join exchange' : 'Continue') +
    '</button></form><p class="motto">Your wishes. Their surprise.</p></section>';
  const form = $('form', main),
    input = $('#code');
  if (input)
    input.oninput = () => {
      input.value = input.value.replace(/\D/g, '').slice(0, 4);
      [...main.querySelectorAll('.digit')].forEach((cell, i) => {
        cell.textContent = i < input.value.length ? '•' : '';
        cell.classList.toggle('current', i === Math.min(3, input.value.length));
      });
    };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('.primary', form),
      error = $('.error', form);
    btn.disabled = true;
    error.textContent = '';
    try {
      await ready;
      const fields = Object.fromEntries(new FormData(form));
      const code = register ? invite : fields.code;
      const result = await request('login', { ...fields, code });
      if (result.needsRegistration) {
        invite = code;
        login(true);
        $('.formfield input').focus();
        return;
      }
      invite = '';
      profile = result.profile;
      csrf = result.csrf;
      history.replaceState(null, '', '#wishlist');
      loadScreen(screenFor('lists')).catch(() => {});
      await render();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  };
}
const hashParts = () => location.hash.slice(1).split('/');
function go(hash) {
  if (location.hash === '#' + hash) render();
  else location.hash = hash;
}
function safeUrl(value) {
  try {
    const u = new URL(value);
    return ['https:', 'http:'].includes(u.protocol) &&
      !u.username &&
      !u.password
      ? u.href
      : null;
  } catch {
    return null;
  }
}
function pic(item, cls = 'thumb') {
  const src =
    typeof item.image_url === 'string' &&
    (/^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(
      item.image_url,
    )
      ? item.image_url
      : null);
  return src
    ? '<img class="' + cls + '" src="' + src + '" alt="">'
    : '<span aria-hidden="true" class="' +
        cls +
        ' placeholder">' +
        icon('gift') +
        '</span>';
}
const money = (p) =>
  p == null || p === ''
    ? ''
    : new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'USD',
        minimumFractionDigits: 2,
      }).format(Number(p));
const back = (href, label) =>
  '<button class="back" data-back="' +
  esc(href) +
  '">' +
  icon('left') +
  esc(label) +
  '</button>';
const head = (title, eyebrow, sub = '') =>
  '<header class="pagehead"><div class="eyebrow">' +
  esc(eyebrow) +
  '</div><h1>' +
  esc(title) +
  '</h1>' +
  (sub ? '<p class="sub">' + esc(sub) + '</p>' : '') +
  '</header>';
const empty = (title, sub) =>
  '<div class="empty"><div class="tile">' +
  icon('gift') +
  '</div><h2>' +
  esc(title) +
  '</h2><p>' +
  esc(sub) +
  '</p></div>';
function setupNav(lists) {
  $('.top').hidden = location.hash !== '#wishlist' && location.hash !== '';
  $('#account').innerHTML =
    '<button class="account" aria-label="Open your account">Christmas 2026</button>';
  $('.account').onclick = () => {
    modal(
      'Your account',
      '<p>' +
        esc(profile.emoji) +
        ' ' +
        esc(profile.display_name) +
        '</p><button class="secondary">Sign out</button>',
    );
    $('.secondary', dialog).onclick = async (e) => {
      e.target.disabled = true;
      try {
        await request('logout');
        signedOut();
      } catch (err) {
        toast(err.message);
        e.target.disabled = false;
      }
    };
  };
  $('#navigation').innerHTML =
    '<nav class="navinner" aria-label="Main navigation"><a href="#wishlist" ' +
    (!lists ? 'aria-current="page"' : '') +
    '>' +
    icon('gift') +
    'Wishlist</a><a href="#lists" ' +
    (lists ? 'aria-current="page"' : '') +
    '>' +
    icon('list') +
    'Lists</a></nav>';
}
async function render() {
  if (!profile) return;
  const stamp = ++viewVersion,
    [section, owner, id] = hashParts(),
    lists = section === 'lists';
  const current = () => stamp === viewVersion && profile;
  const base = lists ? (owner ? 'lists/' + owner : 'lists') : 'wishlist';
  const itemId = lists ? id : owner;
  if (!['', 'wishlist', 'lists', 'add', 'import'].includes(section)) {
    go('wishlist');
    return;
  }
  const previousScreen = visibleScreen;
  visibleScreen =
    section === 'add' || section === 'import' ? null : screenFor(base);
  activeList = base === 'lists' ? null : visibleScreen;
  const screen = visibleScreen;
  const switched = screen !== previousScreen;

  setupNav(lists);
  main.className = 'page';
  main.setAttribute('aria-busy', 'true');
  const peopleHeader = () =>
    head('Wishlists', 'Christmas 2026', 'Make someone’s Christmas.') +
    '<h2 class="tabtitle">Lists</h2>';
  try {
    if (section === 'import') {
      const { showImport } = await import('./import.js');
      if (current()) showImport({ main, request, go, toast, back });
      return;
    }
    if (section === 'add') {
      addGift();
      return;
    }
    if (!screen.result) {
      const person = screens
        .get('lists')
        ?.result?.people.find((p) => p.id === owner);
      main.innerHTML =
        (lists
          ? owner
            ? back('lists', 'Back') +
              '<h1>' +
              esc(person ? person.display_name + '’s wishlist' : 'Wishlist') +
              '</h1>'
            : peopleHeader()
          : '<h1 class="tabtitle">Wishlist</h1>') +
        '<div class="waiting" role="status" aria-label="Loading gifts"></div>';
      const backButton = $('[data-back]', main);
      if (backButton) backButton.onclick = () => go('lists');
      await loadScreen(screen);
      if (!current()) return;
      if (!screen.result) {
        render();
        return;
      }
    } else if (switched) refreshScreen(screen);
    if (lists && !owner) {
      const { people } = screen.result;
      main.innerHTML =
        peopleHeader() +
        (people.length
          ? '<div class="rows">' +
            people
              .map(
                (p) =>
                  '<div class="row"><button class="rowbtn" data-owner="' +
                  esc(p.id) +
                  '"><span class="avatar">' +
                  esc(p.emoji) +
                  '</span><span class="productname">' +
                  esc(p.display_name) +
                  '</span>' +
                  icon('right') +
                  '</button></div>',
              )
              .join('') +
            '</div>'
          : empty(
              'Everyone’s on their way',
              'Other wishlists appear as people join the exchange.',
            ));
      main
        .querySelectorAll('[data-owner]')
        .forEach((b) => (b.onclick = () => go('lists/' + b.dataset.owner)));
      if (switched) window.scrollTo(0, screen.scroll);
      return;
    }
    const { result } = activeList;
    const { items } = result;
    const returning = activeList.detail && !itemId;
    activeList.detail = itemId;
    if (itemId) {
      const item = items.find((i) => i.id === itemId);
      if (!item) {
        go(base);
        return;
      }
      const url = safeUrl(item.product_url);
      main.innerHTML =
        back(base, 'Back') +
        '<section class="details">' +
        pic(item, 'detailimg') +
        '<h1 class="detailtitle">' +
        esc(item.item_name) +
        '</h1><div class="price">' +
        esc(money(item.price)) +
        '</div>' +
        (item.notes ? '<p>' + esc(item.notes) + '</p>' : '') +
        (url
          ? '<a target="_blank" rel="noopener noreferrer" href="' +
            esc(url) +
            '">Visit retailer ' +
            icon('external') +
            '</a>'
          : '') +
        (lists
          ? '<button class="primary reserve" data-reserve="' +
            esc(item.id) +
            '"></button>'
          : '') +
        '</section>';
      if (lists) bindReservation(item, $('.reserve'));
    } else {
      const title = lists
        ? back('lists', 'Back') +
          '<h1>' +
          esc(result.profile.display_name) +
          '’s wishlist</h1><p class="intro">Tap a gift for details or use the checkbox to reserve it.</p>'
        : '<h1 class="tabtitle">Wishlist</h1>';
      const controls =
        '<button id="cancel" class="textbtn" hidden>Cancel</button><button id="delete" class="textbtn danger" hidden disabled>Delete</button>' +
        '<button id="add" class="iconbtn" aria-label="Add gift">' +
        icon('plus') +
        '</button><button id="more" class="iconbtn" aria-label="Select gifts to delete" ' +
        (!items.length ? 'disabled' : '') +
        '>' +
        icon('more') +
        '</button>';
      const toolbar = lists
        ? ''
        : '<div class="toolbar"><span id="count">' +
          items.length +
          ' ' +
          (items.length === 1 ? 'item' : 'items') +
          '</span><div class="actions">' +
          controls +
          '</div></div>';
      main.innerHTML =
        title +
        toolbar +
        (items.length
          ? '<div class="rows">' +
            items
              .map((item) => {
                const url = safeUrl(item.product_url);
                const retailer = url
                  ? new URL(url).hostname.replace(/^www\./, '')
                  : '';
                const subtitle =
                  retailer || (lists ? reservationLabels[item.status] : '');
                const check = lists
                  ? '<button role="checkbox" class="check" data-reserve="' +
                    esc(item.id) +
                    '"></button>'
                  : '<input hidden type="checkbox" aria-label="Select ' +
                    esc(item.item_name) +
                    '" data-select="' +
                    esc(item.id) +
                    '">';
                return (
                  '<div class="row"><button class="rowbtn" data-item="' +
                  esc(item.id) +
                  '">' +
                  pic(item) +
                  '<span class="productname">' +
                  esc(item.item_name) +
                  (subtitle ? '<small>' + esc(subtitle) + '</small>' : '') +
                  '</span></button><div class="rowend"><span class="price">' +
                  esc(money(item.price)) +
                  '</span>' +
                  check +
                  '</div></div>'
                );
              })
              .join('') +
            '</div>'
          : empty(
              lists ? 'No gifts yet' : 'Your wishlist is ready',
              lists
                ? 'Check back when they’ve added their first gift.'
                : 'Add your first gift to get started.',
            ));
      main.querySelectorAll('[data-item]').forEach(
        (b) =>
          (b.onclick = () => {
            if (selecting && !lists) {
              b.closest('.row').querySelector('input').click();
            } else go(base + '/' + b.dataset.item);
          }),
      );
      main.querySelectorAll('[data-reserve]').forEach((button) =>
        bindReservation(
          items.find((item) => item.id === button.dataset.reserve),
          button,
        ),
      );
      if (returning || switched) window.scrollTo(0, activeList.scroll);
      if ($('#add')) $('#add').onclick = () => go('add');
      if (!lists) {
        const itemCount = $('#count').textContent;
        function selectionMode(active) {
          selecting = active;
          selected.clear();
          $('#add').hidden = $('#more').hidden = active;
          $('#cancel').hidden = $('#delete').hidden = !active;
          main.querySelectorAll('[data-select]').forEach((box) => {
            box.hidden = !active;
            box.checked = false;
          });
          if (active) updateDeletion();
          else $('#count').textContent = itemCount;
        }
        $('#more').onclick = () => selectionMode(true);
        $('#cancel').onclick = () => selectionMode(false);
        main.querySelectorAll('[data-select]').forEach((c) => {
          c.checked = selected.has(c.dataset.select);
          c.onchange = () => {
            if (c.checked) selected.add(c.dataset.select);
            else selected.delete(c.dataset.select);
            updateDeletion();
          };
        });
        selectionMode(false);
        $('#delete').onclick = () => {
          modal(
            'Delete selected gifts?',
            '<p>This permanently removes ' +
              selected.size +
              ' selected gift' +
              (selected.size === 1 ? '' : 's') +
              ' from your wishlist.</p><div class="form-actions"><button class="primary">Delete gifts</button><button class="secondary">Keep gifts</button></div>',
          );
          $('.secondary', dialog).onclick = () => dialog.close();
          $('.primary', dialog).onclick = async (e) => {
            e.target.disabled = true;
            try {
              await request('delete', { ids: [...selected] });
              activeList = null;
              selecting = false;
              selected.clear();
              dialog.close();
              await render();
            } catch (err) {
              toast(err.message);
              e.target.disabled = false;
            }
          };
        };
      }
    }
    main
      .querySelectorAll('[data-back]')
      .forEach((b) => (b.onclick = () => go(b.dataset.back)));
  } catch (err) {
    if (current()) {
      main.innerHTML =
        '<p role="alert">' +
        esc(err.message) +
        '</p><button class="smallbtn">Try again</button>';
      $('.smallbtn', main).onclick = render;
    }
  } finally {
    if (stamp === viewVersion) main.removeAttribute('aria-busy');
  }
}
function updateDeletion() {
  const b = $('#delete');
  b.disabled = !selected.size;
  $('#count').textContent = selected.size + ' selected';
}
const reservationLabels = {
  available: 'Available',
  mine: 'Reserved by you',
  locked: 'Already reserved',
};
function bindReservation(item, button) {
  button.onclick = () => reserve(item);
  showReservation(item, button);
}
function showReservation(item, button) {
  const locked = item.status === 'locked',
    mine = item.status === 'mine';
  const pending = pendingReservations.has(item.id);
  button.disabled = locked || pending;
  button.setAttribute('aria-busy', String(pending));
  if (button.classList.contains('reserve')) {
    button.innerHTML =
      icon(locked ? 'lock' : 'gift') +
      (locked ? 'Reserved' : mine ? 'Release reservation' : 'Reserve');
    return;
  }
  button.className = 'check ' + item.status;
  button.setAttribute('aria-checked', String(locked || mine));
  button.setAttribute(
    'aria-label',
    (locked ? 'Reserved' : mine ? 'Release' : 'Reserve') + ' ' + item.item_name,
  );
  button.innerHTML = locked ? icon('lock') : mine ? icon('check') : '';
  if (!safeUrl(item.product_url))
    $('small', button.closest('.row')).textContent =
      reservationLabels[item.status];
}
function updateReservation(id, status) {
  const screen = [...screens.values()].find((entry) =>
    entry.result?.items?.some((row) => row.id === id && row.status),
  );
  const item = screen?.result.items.find((row) => row.id === id);
  if (!item?.status) return;
  screen.revision++;
  item.status = status;
  if (screen !== activeList) return;
  const button = main.querySelector('[data-reserve="' + id + '"]');
  if (button) showReservation(item, button);
}
async function reserve(item) {
  if (pendingReservations.has(item.id) || item.status === 'locked') return;
  const session = csrf;
  const before = item.status;
  const release = before === 'mine';
  let status = release ? 'available' : 'mine';
  pendingReservations.add(item.id);
  updateReservation(item.id, status);
  try {
    await request(release ? 'release' : 'reserve', { id: item.id });
    if (session === csrf)
      toast(release ? 'Reservation released.' : 'Gift reserved.');
  } catch (err) {
    if (session !== csrf) return;
    status = err.status === 409 ? 'locked' : before;
    toast(err.message);
    if (err.status !== 409 && activeList?.result?.items.includes(item)) {
      // A disconnected response may have been committed. Reconcile just this gift.
      const list = activeList;
      try {
        const fresh = await request('list', { id: list.result.profile.id });
        const actual = fresh.items.find((row) => row.id === item.id);
        if (actual) status = actual.status;
        else if (activeList === list) {
          list.result.items = fresh.items;
          if (list.detail === item.id) go(list.base);
          else if (!list.detail) render();
        }
      } catch {
        /* Keep the last confirmed state when offline. */
      }
    }
  } finally {
    if (session === csrf) {
      pendingReservations.delete(item.id);
      updateReservation(item.id, status);
    }
  }
}
function addGift() {
  main.innerHTML =
    back('wishlist', 'Back') +
    '<div class="section-heading"><h1>Add a gift</h1><a href="#import">Import list</a></div><form class="giftform"><label class="formfield">Item name<input name="item_name" placeholder="What are you wishing for?" maxlength="120" required></label><label class="formfield">Product link (optional)<input type="url" name="product_url" placeholder="https://amazon.com/..." maxlength="2048"></label><div class="previewline" aria-live="polite">Product links are checked for a preview image.</div><label class="formfield">Upload an image (optional)<input name="file" type="file" accept="image/jpeg,image/png,image/webp"></label><label class="formfield">Price (optional)<input name="price" type="number" step="0.01" min="0" max="9999999.99" inputmode="decimal" placeholder="$0.00"></label><label class="formfield">Notes (optional)<textarea name="notes" placeholder="Size, color, model..." maxlength="2000"></textarea></label><p class="error" role="alert"></p><div class="form-actions"><button class="primary">Add to wishlist</button></div></form>';
  $('[data-back]', main).onclick = () => go('wishlist');
  const form = $('form', main),
    url = form.elements.product_url,
    file = form.elements.file,
    preview = $('.previewline', form),
    error = $('.error', form);
  let serial = 0,
    savedURL = '',
    image = null,
    work = Promise.resolve(),
    fileError = false;
  function showImage(src, msg) {
    preview.textContent = msg;
    if (src) {
      const img = document.createElement('img');
      img.alt = 'Product preview';
      img.src = src;
      preview.append(img);
    }
  }
  function retrieve() {
    if (file.files.length || savedURL === url.value.trim()) return;
    const value = (savedURL = url.value.trim()),
      seq = ++serial;
    image = null;
    showImage(null, '');
    if (!value || !url.validity.valid) return;
    showImage(null, 'Looking for a product image…');
    work = request('preview', { url: value })
      .then((data) => {
        if (seq !== serial) return;
        image = data.image_url;
        showImage(
          image,
          image
            ? 'Product preview'
            : 'No preview available. You can upload a photo below.',
        );
      })
      .catch((err) => {
        if (seq === serial)
          showImage(null, err.message + ' You can upload a photo below.');
      });
  }
  url.onblur = retrieve;
  file.onchange = () => {
    const f = file.files[0],
      seq = ++serial;
    image = null;
    fileError = false;
    savedURL = '';
    error.textContent = '';
    if (!f) {
      showImage(null, '');
      retrieve();
      return;
    }
    if (f.size > 2 * 1024 * 1024) {
      fileError = true;
      showImage(null, 'Choose a file smaller than 2 MB.');
      return;
    }
    showImage(null, 'Preparing your image…');
    work = (async () => {
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Could not read that file.'));
        reader.readAsDataURL(f);
      });
      const result = await request('upload', { data });
      if (seq === serial) {
        image = result.image_url;
        showImage(image, 'Uploaded image');
      }
    })().catch((err) => {
      if (seq === serial) {
        fileError = true;
        showImage(null, err.message);
      }
    });
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const b = $('.primary', form);
    b.disabled = true;
    error.textContent = '';
    try {
      retrieve();
      for (const el of form.elements) el.disabled = true;
      await work;
      if (fileError) throw new Error('Replace or clear the selected image.');
      await request('add', {
        item_name: form.elements.item_name.value,
        product_url: url.value,
        price: form.elements.price.value,
        notes: form.elements.notes.value,
        image_url: image,
      });
      if (form.isConnected) go('wishlist');
      toast('Gift added to your wishlist.');
    } catch (err) {
      error.textContent = err.message;
    } finally {
      for (const el of form.elements) el.disabled = false;
    }
  };
}
window.addEventListener('hashchange', () => {
  selecting = false;
  selected.clear();
  if (dialog.open) dialog.close();
  if (!activeList || location.hash !== '#' + activeList.base) {
    if (visibleScreen && !visibleScreen.detail)
      visibleScreen.scroll = window.scrollY;
    window.scrollTo(0, 0);
  }
  render();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && profile) refreshScreen(visibleScreen);
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted) location.reload();
});
$('.top').hidden = true;
login();
const ready = request().catch(() => {});
