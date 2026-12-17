import { parseList, readList } from './read-list.js';

function pastedText(html) {
  // Template contents stay inert, including remote images and scripts.
  const template = document.createElement('template');
  template.innerHTML = html;
  const root = template.content;
  root.querySelectorAll('style,script,noscript').forEach((el) => el.remove());
  if (!root.querySelector('a[href]')) return '';
  for (const link of root.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href');
    if (/^https?:\/\//i.test(href) && href !== link.textContent.trim())
      link.after(' ' + href + ' ');
  }
  for (const el of root.querySelectorAll('p,div,li,br,tr')) el.after('\n');
  return root.textContent.trim();
}
export function showImport({ main, request, go, toast, back }) {
  main.innerHTML =
    back('add', 'Back') +
    '<h1>Import list</h1><div id="source"><p class="intro">Paste one gift per line or choose a file. Put notes after a dash or on a line starting with “Notes:”.</p><label class="formfield">Paste your list<textarea rows="7" maxlength="100000" placeholder="Headphones – silver&#10;https://example.com/headphones&#10;Wool socks – size M"></textarea></label><label class="formfield">Choose a file<input type="file" accept=".txt,.pdf,.doc,.docx"></label><p class="previewline">TXT, PDF or Word · Up to 5 MB</p><p class="intro">Files are read on this device. Review each gift before saving.</p><button class="primary">Review gifts</button></div><p class="error" role="alert"></p><form id="review" hidden></form>';
  const source = main.querySelector('#source'),
    input = source.querySelector('textarea'),
    file = source.querySelector('input'),
    review = main.querySelector('#review'),
    error = main.querySelector('.error'),
    button = source.querySelector('button'),
    previous = main.querySelector('.back');
  const alive = () => source.isConnected;
  previous.onclick = () => {
    if (review.hidden) go('add');
    else {
      review.hidden = true;
      source.hidden = false;
      error.textContent = '';
    }
  };
  input.onpaste = (e) => {
    const rich = e.clipboardData?.getData('text/html');
    if (!rich || rich.length > 1000000) return;
    const text = pastedText(rich);
    if (text) {
      e.preventDefault();
      input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end');
      file.value = '';
    }
  };
  input.oninput = () => (file.value = '');
  file.onchange = () => {
    if (file.files.length) input.value = '';
  };
  button.onclick = async () => {
    error.textContent = '';
    button.disabled = true;
    button.textContent = 'Reading list…';
    try {
      const text = file.files.length
        ? await readList(file.files[0])
        : input.value;
      if (!alive()) return;
      const gifts = parseList(text);
      if (!gifts.length)
        throw Error(
          'No readable gifts found. For scans, copy the text with your phone and paste it here.',
        );
      const { items } = await request('own');
      if (!alive()) return;
      source.hidden = true;
      review.hidden = false;
      review.innerHTML =
        '<p class="intro">Check the names, links and notes. Uncheck any gifts to skip them.</p><div class="candidates"></div><p class="error" role="alert"></p><button class="primary">Add to wishlist</button>';
      const rows = review.querySelector('.candidates'),
        submit = review.querySelector('button'),
        problem = review.querySelector('.error');
      const key = (item) =>
        item.item_name.trim().toLowerCase() +
        '|' +
        (item.product_url || '').trim().replace(/\/$/, '');
      const seen = new Set(items.map(key));
      let remaining = 50 - items.length;
      for (const { possibleHeading, ...gift } of gifts) {
        const row = document.createElement('fieldset');
        row.innerHTML =
          '<label class="include"><input type="checkbox"> Include gift</label><label class="formfield">Item name<input name="item_name" required maxlength="120"></label><label class="formfield">Product link<input name="product_url" type="url" maxlength="2048" placeholder="Optional"></label><label class="formfield">Notes<textarea name="notes" rows="2" maxlength="2000"></textarea></label>';
        const box = row.querySelector('input');
        box.checked = !possibleHeading && !seen.has(key(gift));
        if (possibleHeading)
          row.querySelector('.include').append(' · Possible heading');
        else if (!box.checked)
          row.querySelector('.include').append(' · Possible duplicate');
        if (!possibleHeading) seen.add(key(gift));
        for (const [name, value] of Object.entries(gift))
          row.elements.namedItem(name).value = value;
        rows.append(row);
      }
      function refresh() {
        let count = 0;
        for (const row of rows.children) {
          const include = row.querySelector('input').checked;
          if (include) count++;
          row
            .querySelectorAll('[name]')
            .forEach((el) => (el.disabled = !include));
        }
        problem.textContent =
          count > remaining
            ? 'Your wishlist has room for ' +
              remaining +
              ' more. Uncheck gifts to continue.'
            : '';
        submit.disabled = !count || count > remaining;
        submit.textContent =
          'Add ' + count + (count === 1 ? ' gift' : ' gifts');
      }
      review.onchange = refresh;
      refresh();
      window.scrollTo(0, 0);
      review.onsubmit = async (e) => {
        e.preventDefault();
        if (submit.disabled) return;
        const queue = [...rows.children].filter(
          (row) => row.querySelector('input').checked,
        );
        submit.disabled = previous.disabled = true;
        review.onchange = null;
        for (const row of rows.children) row.disabled = true;
        let saved = 0;
        // Fetch the next two previews while keeping writes ordered and retryable.
        const previews = new Map();
        function startPreview(row) {
          if (!row || previews.has(row)) return;
          const url = row.elements.namedItem('product_url').value.trim();
          if (url)
            previews.set(
              row,
              request('preview', { url })
                .then((result) => result.image_url)
                .catch(() => null),
            );
        }
        try {
          for (const row of queue) {
            if (!alive()) return;
            submit.textContent =
              'Adding ' + (saved + 1) + ' of ' + queue.length + '…';
            const gift = {};
            for (const el of row.querySelectorAll('[name]'))
              gift[el.name] = el.value.trim();
            startPreview(row);
            startPreview(queue[saved + 1]);
            if (previews.has(row)) gift.image_url = await previews.get(row);
            if (!alive()) return;
            await request('add', gift);
            saved++;
            remaining--;
            row.remove();
          }
          if (alive()) {
            go('wishlist');
            toast(saved + (saved === 1 ? ' gift added.' : ' gifts added.'));
          }
        } catch (err) {
          if (!alive()) return;
          previous.disabled = false;
          for (const row of rows.children) row.disabled = false;
          review.onchange = refresh;
          refresh();
          problem.textContent =
            saved +
            ' saved. ' +
            err.message +
            ' Check the remaining gifts before retrying.';
          problem.scrollIntoView({ block: 'center' });
        }
      };
    } catch (err) {
      error.textContent =
        file.files.length &&
        !/^(No readable|Choose a|Save this|Review up to|Enter your|Too many)/.test(
          err.message,
        )
          ? 'Could not read this list. Try an unlocked document or paste the text.'
          : err.message;
    } finally {
      button.disabled = false;
      button.textContent = 'Review gifts';
    }
  };
}
