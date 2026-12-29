
/* PageTurn — client-side PDF bookshelf.
   PDFs are stored locally in IndexedDB.
*/
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const DB_NAME = 'pageturn-library';
  const STORE = 'books';

  const PALETTES = [
    ['#738984','#344d4a'],
    ['#c38d70','#704b43'],
    ['#687892','#303e59'],
    ['#a79a75','#625b42'],
    ['#8b7184','#4d3c53'],
    ['#9c765f','#533f36'],
    ['#6d858e','#354952'],
    ['#b27d77','#694b4a']
  ];

  let db, books = [];
  let currentBook = null;
  let pdfDoc = null;
  let flipBook = null;
  let currentPage = 1;
  let zoom = 1;
  let toastTimer;
  let currentObjectUrl = null;
  let pageSizes = [];
  let thumbBusy = false;

  const openDB = () => new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);

    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(STORE)) {
        d.createObjectStore(STORE, {keyPath:'id'});
      }
    };

    req.onsuccess = () => {
      db = req.result;
      resolve(db);
    };

    req.onerror = () => reject(req.error);
  });

  const transact = (mode, fn) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    let req;

    try {
      req = fn(store);
    } catch (e) {
      reject(e);
      return;
    }

    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });

  const getAll = () => transact('readonly', s => s.getAll());
  const putBook = b => transact('readwrite', s => s.put(b));
  const removeBook = id => transact('readwrite', s => s.delete(id));
  const getBook = id => transact('readonly', s => s.get(id));

  const toast = msg => {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(
      () => el.classList.remove('show'), 2600
    );
  };

  const esc = s => String(s).replace(/[&<>"']/g, c => ({
    '&':'&amp;',
    '<':'&lt;',
    '>':'&gt;',
    '"':'&quot;',
    "'":'&#39;'
  }[c]));

  const formatSize = n =>
    n < 1024 * 1024
      ? `${Math.max(1, Math.round(n / 1024))} KB`
      : `${(n / 1024 / 1024).toFixed(1)} MB`;

  const palette = id =>
    PALETTES[(parseInt(id.slice(-2), 16) || 0) % PALETTES.length];

  const coverHTML = (book, extra = '') => {
    const [a, b] = palette(book.id);
    const title = esc(book.title);

    return `
      <div class="cover ${extra}"
        style="background:linear-gradient(145deg,${a},${b})">
        <div class="cover-spine"></div>
        <div class="cover-kicker">A BOOK TO RETURN TO</div>
        <div class="cover-title">${title}</div>
        <div class="cover-author">PDF EDITION</div>
      </div>`;
  };

  function renderLibrary() {
    const grid = $('bookGrid');
    const empty = $('emptyState');

    $('bookCount').textContent =
      `${books.length} ${books.length === 1 ? 'BOOK' : 'BOOKS'}`;

    empty.hidden = books.length > 0;

    grid.innerHTML = books.map(b => `
      <article class="book-card"
        data-id="${b.id}"
        tabindex="0"
        aria-label="Open ${esc(b.title)}">

        <button class="delete-book"
          data-delete="${b.id}"
          title="Remove book"
          aria-label="Remove book">×</button>

        <div class="cover-wrap">${coverHTML(b)}</div>

        <h3 class="book-title">${esc(b.title)}</h3>

        <div class="book-detail">
          <span>${b.pages || 'PDF'} pages</span>
          <span>
            ${b.lastRead
              ? `Page ${b.lastRead}`
              : formatSize(b.size)}
          </span>
        </div>
      </article>
    `).join('');

    const recent = [...books]
      .filter(b => b.lastOpened)
      .sort((a, b) => b.lastOpened - a.lastOpened)[0];

    $('continueSection').hidden = !recent;

    if (recent) {
      const [a, c] = palette(recent.id);

      $('continueCard').innerHTML = `
        <div class="continue-card" data-open="${recent.id}">
          <div class="continue-mini"
            style="background:linear-gradient(145deg,${a},${c})">
          </div>

          <div>
            <h3>${esc(recent.title)}</h3>
            <p>Page ${recent.lastRead || 1} · ${recent.pages || 'PDF'} pages</p>

            <div class="progress-track">
              <span style="width:${
                Math.max(
                  2,
                  Math.min(
                    100,
                    100 * (recent.lastRead || 1) /
                    (recent.pages || 1)
                  )
                )
              }%"></span>
            </div>
          </div>
        </div>`;
    }
  }

  function showLibrary() {
    $('readerView').hidden = true;
    $('libraryView').hidden = false;
    $('topTitle').textContent = 'Your bookshelf';

    $('sidebar').classList.remove('open');
    document.body.classList.remove('reading');

    if (flipBook) {
      try { flipBook.destroy(); } catch {}
      flipBook = null;
    }

    if (pdfDoc) {
      try { pdfDoc.destroy(); } catch {}
      pdfDoc = null;
    }

    if (currentObjectUrl) {
      URL.revokeObjectURL(currentObjectUrl);
      currentObjectUrl = null;
    }

    currentBook = null;
    $('bookMount').innerHTML = '';
    $('bookLoading').hidden = false;
  }

  async function importFile(file) {
    if (!file) return;

    if (
      file.type !== 'application/pdf' &&
      !file.name.toLowerCase().endsWith('.pdf')
    ) {
      toast('Please choose a PDF file.');
      return;
    }

    if (file.size > 250 * 1024 * 1024) {
      toast('This reader currently supports PDFs up to 250 MB.');
      return;
    }

    try {
      const bytes = await file.arrayBuffer();

      const loading = pdfjsLib.getDocument({
        data: bytes.slice(0)
      });

      const doc = await loading.promise;

      const title = file.name
        .replace(/\.pdf$/i, '')
        .replace(/[_-]+/g, ' ')
        .trim() || 'Untitled book';

      const id = crypto.randomUUID();

      const item = {
        id,
        title,
        blob: new Blob([bytes], {
          type: 'application/pdf'
        }),
        size: file.size,
        pages: doc.numPages,
        lastRead: 1,
        createdAt: Date.now(),
        lastOpened: Date.now(),
        bookmarks: []
      };

      await putBook(item);
      await doc.destroy();

      books.unshift(item);
      renderLibrary();

      $('importModal').hidden = true;
      toast('Your book has been added to the shelf.');

      await openBook(id);

    } catch (err) {
      console.error(err);
      toast(
        'Could not open this PDF. It may be damaged or password-protected.'
      );
    }
  }

  async function openBook(id) {
    const book = books.find(b => b.id === id) ||
      await getBook(id);

    if (!book) return;

    currentBook = book;
    currentPage = Math.max(
      1,
      Math.min(book.pages, book.lastRead || 1)
    );

    zoom = 1;

    $('libraryView').hidden = true;
    $('readerView').hidden = false;
    $('topTitle').textContent = book.title;
    $('readerBookTitle').textContent = book.title;

    $('bookMount').innerHTML = '';
    $('bookLoading').hidden = false;
    $('thumbnailTray').hidden = true;

    $('pageInput').value = currentPage;
    $('totalPages').textContent = book.pages;
    $('zoomValue').textContent = '100%';

    $('bookmarkBtn').style.color =
      (book.bookmarks || []).includes(currentPage)
        ? '#b77e56'
        : '';

    try {
      if (flipBook) {
        try { flipBook.destroy(); } catch {}
        flipBook = null;
      }

      if (pdfDoc) {
        try { await pdfDoc.destroy(); } catch {}
        pdfDoc = null;
      }

      if (currentObjectUrl) {
        URL.revokeObjectURL(currentObjectUrl);
        currentObjectUrl = null;
      }

      const bytes = await book.blob.arrayBuffer();

      pdfDoc = await pdfjsLib.getDocument({
        data: bytes
      }).promise;

      pageSizes = [];

      for (
        let i = 1;
        i <= pdfDoc.numPages;
        i++
      ) {
        const p = await pdfDoc.getPage(i);
        const v = p.getViewport({scale: 1});

        pageSizes.push({
          width: v.width,
          height: v.height
        });

        p.cleanup();
      }

      await buildFlipbook();

      book.lastOpened = Date.now();
      book.lastRead = currentPage;
      currentBook = book;

      await putBook(book);
      renderLibrary();

    } catch (err) {
      console.error(err);
      toast('There was a problem preparing this PDF.');
      showLibrary();
    }
  }
  
  function getBookDimensions() {
    const stage = $('readerStage');
    const rect = stage.getBoundingClientRect();

    const portrait = pageSizes[currentPage - 1] ||
      {width: 595, height: 842};

    const aspect = portrait.width / portrait.height;
    const mobile = window.innerWidth <= 650;

    let pageH = Math.min(
      rect.height - (mobile ? 40 : 75),
      mobile ? rect.width * 1.10 : rect.height * 0.76
    );

    let pageW = pageH * aspect;

    const maxW = (
      rect.width - (mobile ? 70 : 180)
    ) / (mobile ? 1 : 2);

    if (pageW > maxW) {
      pageW = maxW;
      pageH = pageW / aspect;
    }

    pageW = Math.max(100, Math.floor(pageW * zoom));
    pageH = Math.max(130, Math.floor(pageH * zoom));

    return {
      width: pageW,
      height: pageH
    };
  }

  async function renderPageCanvas(
    pageNo,
    width,
    height,
    highQuality = false
  ) {
    const page = await pdfDoc.getPage(pageNo);
    const base = page.getViewport({scale: 1});

    const scale = (width / base.width) *
      (highQuality ? 1.5 : 1);

    const viewport = page.getViewport({scale});

    const canvas = document.createElement('canvas');

    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);

    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d', {
      alpha: false
    });

    ctx.fillStyle = '#fff';

    ctx.fillRect(
      0,
      0,
      canvas.width,
      canvas.height
    );

    await page.render({
      canvasContext: ctx,
      viewport,
      background: 'rgb(255,255,255)'
    }).promise;

    page.cleanup();

    return canvas;
  }

  async function buildFlipbook() {
    const dims = getBookDimensions();
    const host = $('bookMount');

    host.innerHTML = '';

    const pages = [];
    const rendered = new Map();
    const pending = new Map();

    let renderRun = 0;

    // Create lightweight page containers.
    // Actual PDF pages are rendered only when needed.

    for (
      let n = 1;
      n <= pdfDoc.numPages;
      n++
    ) {
      const wrap = document.createElement('div');

      wrap.className = 'pdf-page';

      wrap.style.cssText =
        `background:#fff;width:${dims.width}px;height:${dims.height}px;overflow:hidden;`;

      pages.push(wrap);
    }

    async function renderOne(pageNo) {
      if (
        pageNo < 1 ||
        pageNo > pdfDoc.numPages
      ) return;

      if (rendered.has(pageNo)) return;

      if (pending.has(pageNo)) {
        return pending.get(pageNo);
      }

      const task = (async () => {
        const canvas = await renderPageCanvas(
          pageNo,
          dims.width,
          dims.height
        );

        if (
          !pdfDoc ||
          !currentBook ||
          !pages[pageNo - 1]
        ) return;

        pages[pageNo - 1].replaceChildren(canvas);

        rendered.set(pageNo, canvas);
      })();

      pending.set(pageNo, task);

      try {
        await task;
      } finally {
        pending.delete(pageNo);
      }
    }

    async function renderNearby(centerPage) {
      const run = ++renderRun;

      // Current page plus nearby pages.
      const first = Math.max(1, centerPage - 2);
      const last = Math.min(
        pdfDoc.numPages,
        centerPage + 5
      );

      const keep = new Set();

      for (
        let n = first;
        n <= last;
        n++
      ) {
        keep.add(n);
      }

      await Promise.all(
        [...keep].map(renderOne)
      );

      if (run !== renderRun) return;

      // Release old page canvases from memory.
      for (const [n, canvas] of rendered) {
        if (!keep.has(n)) {
          canvas.width = 1;
          canvas.height = 1;
          canvas.remove();

          rendered.delete(n);
        }
      }
    }

    // Prepare initial pages.
    await renderNearby(currentPage);

    $('bookLoading').hidden = true;

    if (
      typeof St === 'undefined' ||
      typeof St.PageFlip !== 'function'
    ) {
      throw new Error(
        'Page flip library failed to load'
      );
    }

    flipBook = new St.PageFlip(host, {
      width: dims.width,
      height: dims.height,

      size: 'fixed',

      minWidth: 100,
      minHeight: 130,

      maxWidth: 2400,
      maxHeight: 3200,

      drawShadow: true,
      flippingTime: 850,

      usePortrait: window.innerWidth <= 650,

      startPage: currentPage - 1,

      autoSize: false,

      maxShadowOpacity: 0.22,

      showCover: true,
      mobileScrollSupport: true,

      swipeDistance: 25,
      clickEventForward: true,
      useMouseEvents: true,
      showPageCorners: true,
      disableFlipByClick: false
    });

    flipBook.loadFromHTML(pages);

    flipBook.on('flip', e => {
      currentPage = e.data + 1;

      syncReaderUI();
      saveProgress();

      renderNearby(currentPage).catch(err => {
        console.error(
          'Nearby page rendering failed:',
          err
        );
      });
    });

    flipBook.on('changeState', e => {
      if (e.data === 'read') {
        syncReaderUI();
      }
    });

    syncReaderUI();
  }

  function syncReaderUI() {
    if (!currentBook) return;

    const total = currentBook.pages;

    $('pageInput').value = currentPage;
    $('totalPages').textContent = total;

    $('prevBtn').disabled =
      $('prevSmall').disabled = currentPage <= 1;

    $('nextBtn').disabled =
      $('nextSmall').disabled = currentPage >= total;

    $('firstPage').disabled = currentPage <= 1;
    $('lastPage').disabled = currentPage >= total;

    $('bookmarkBtn').style.color =
      (currentBook.bookmarks || []).includes(currentPage)
        ? '#b77e56'
        : '';

    document.querySelectorAll('.thumb-item')
      .forEach(el => {
        el.classList.toggle(
          'active',
          Number(el.dataset.page) === currentPage
        );
      });

    const active = document.querySelector(
      '.thumb-item.active'
    );

    if (
      active &&
      $('thumbnailTray').hidden === false
    ) {
      active.scrollIntoView({
        block: 'nearest',
        inline: 'center',
        behavior: 'smooth'
      });
    }
  }

  let progressTimer;

  function saveProgress() {
    if (!currentBook) return;

    currentBook.lastRead = currentPage;

    clearTimeout(progressTimer);

    progressTimer = setTimeout(() => {
      putBook(currentBook).catch(console.error);
    }, 300);
  }

  function goTo(n) {
    if (!flipBook) return;

    n = Math.max(
      1,
      Math.min(
        currentBook.pages,
        Math.round(n) || 1
      )
    );

    if (n === currentPage) return;

    flipBook.turnToPage(n - 1);

    currentPage = n;

    syncReaderUI();
    saveProgress();
  }

  async function makeThumbnails() {
    if (thumbBusy || !pdfDoc) return;

    thumbBusy = true;

    const strip = $('thumbStrip');
    strip.innerHTML = '';

    try {
      for (
        let n = 1;
        n <= pdfDoc.numPages;
        n++
      ) {
        const item = document.createElement('button');

        item.className = 'thumb-item';
        item.dataset.page = n;
        item.title = `Go to page ${n}`;

        const cnv = await renderPageCanvas(
          n,
          52,
          68
        );

        cnv.style.width = '100%';
        cnv.style.height = '100%';

        item.appendChild(cnv);

        const label = document.createElement('span');
        label.textContent = n;

        item.appendChild(label);

        item.addEventListener('click', () => goTo(n));

        strip.appendChild(item);
      }

      syncReaderUI();

    } catch (e) {
      console.error(e);
      toast('Could not create page previews.');

    } finally {
      thumbBusy = false;
    }
  }

  function toggleThumbnails() {
    const tray = $('thumbnailTray');

    tray.hidden = !tray.hidden;

    if (
      !tray.hidden &&
      $('thumbStrip').childElementCount === 0
    ) {
      makeThumbnails();
    }
  }

  async function rebuildAtZoom() {
    if (!currentBook || !pdfDoc) return;

    const page = currentPage;
    const old = flipBook;

    try {
      if (old) {
        old.destroy();
        flipBook = null;
      }

      await buildFlipbook();
      goTo(page);

      $('zoomValue').textContent =
        `${Math.round(zoom * 100)}%`;

    } catch (e) {
      console.error(e);
    }
  }

  function setModal(open) {
    $('importModal').hidden = !open;
  }

  function toggleFullscreen() {
    const el = $('readerView');

    if (!document.fullscreenElement) {
      (
        el.requestFullscreen?.() ||
        document.documentElement.requestFullscreen?.()
      )?.catch?.(() => {});

    } else {
      document.exitFullscreen?.();
    }
  }

  async function downloadPdf() {
    if (!currentBook) return;

    const url = URL.createObjectURL(
      currentBook.blob
    );

    const a = document.createElement('a');

    a.href = url;
    a.download = `${currentBook.title}.pdf`;

    a.click();

    setTimeout(
      () => URL.revokeObjectURL(url),
      1200
    );
  }

  async function deleteBook(id) {
    const b = books.find(x => x.id === id);

    if (!b) return;

    if (!confirm(
      `Remove “${b.title}” from your PageTurn library?`
    )) return;

    await removeBook(id);

    books = books.filter(x => x.id !== id);

    if (currentBook?.id === id) {
      showLibrary();
    }

    renderLibrary();
    toast('Book removed from this device.');
  }

  // Import controls

  $('importBtn').addEventListener(
    'click',
    () => setModal(true)
  );

  $('emptyImportBtn').addEventListener(
    'click',
    () => setModal(true)
  );

  $('modalClose').addEventListener(
    'click',
    () => setModal(false)
  );

  $('importModal').addEventListener('click', e => {
    if (e.target === $('importModal')) {
      setModal(false);
    }
  });

  $('dropZone').addEventListener(
    'click',
    () => $('pdfInput').click()
  );

  $('pdfInput').addEventListener('change', e => {
    importFile(e.target.files[0]);
    e.target.value = '';
  });

  $('dropZone').addEventListener('dragover', e => {
    e.preventDefault();
    $('dropZone').classList.add('dragover');
  });

  $('dropZone').addEventListener('dragleave', () => {
    $('dropZone').classList.remove('dragover');
  });

  $('dropZone').addEventListener('drop', e => {
    e.preventDefault();

    $('dropZone').classList.remove('dragover');

    importFile(e.dataTransfer.files[0]);
  });

  document.addEventListener('dragover', e => {
    e.preventDefault();
  });

  document.addEventListener('drop', e => {
    if (!$('importModal').hidden) {
      e.preventDefault();
      importFile(e.dataTransfer.files[0]);
    }
  });

  // Bookshelf controls

  $('bookGrid').addEventListener('click', e => {
    const del = e.target.closest('[data-delete]');

    if (del) {
      e.stopPropagation();
      deleteBook(del.dataset.delete);
      return;
    }

    const card = e.target.closest('[data-id]');

    if (card) {
      openBook(card.dataset.id);
    }
  });

  $('bookGrid').addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
      const card = e.target.closest('[data-id]');

      if (card) {
        e.preventDefault();
        openBook(card.dataset.id);
      }
    }
  });

  $('continueCard').addEventListener('click', e => {
    const c = e.target.closest('[data-open]');

    if (c) {
      openBook(c.dataset.open);
    }
  });

  // Navigation

  $('backToLibrary').addEventListener(
    'click',
    showLibrary
  );

  $('prevBtn').addEventListener(
    'click',
    () => flipBook?.flipPrev()
  );

  $('nextBtn').addEventListener(
    'click',
    () => flipBook?.flipNext()
  );

  $('prevSmall').addEventListener(
    'click',
    () => flipBook?.flipPrev()
  );

  $('nextSmall').addEventListener(
    'click',
    () => flipBook?.flipNext()
  );

  $('firstPage').addEventListener(
    'click',
    () => goTo(1)
  );

  $('lastPage').addEventListener(
    'click',
    () => goTo(currentBook?.pages || 1)
  );

  $('pageInput').addEventListener('change', e => {
    goTo(Number(e.target.value));
  });

  // Thumbnails and zoom

  $('thumbToggle').addEventListener(
    'click',
    toggleThumbnails
  );

  $('zoomIn').addEventListener('click', () => {
    zoom = Math.min(
      1.5,
      +(zoom + 0.1).toFixed(2)
    );

    rebuildAtZoom();
  });

  $('zoomOut').addEventListener('click', () => {
    zoom = Math.max(
      0.7,
      +(zoom - 0.1).toFixed(2)
    );

    rebuildAtZoom();
  });

  $('fitBtn').addEventListener('click', () => {
    zoom = 1;
    rebuildAtZoom();
  });

  $('fullscreenBtn').addEventListener(
    'click',
    toggleFullscreen
  );

  $('downloadBtn').addEventListener(
    'click',
    downloadPdf
  );

  // Bookmarks

  $('bookmarkBtn').addEventListener(
    'click',
    async () => {
      if (!currentBook) return;

      const arr = currentBook.bookmarks || [];
      const i = arr.indexOf(currentPage);

      if (i >= 0) {
        arr.splice(i, 1);
      } else {
        arr.push(currentPage);
      }

      currentBook.bookmarks = arr;

      await putBook(currentBook);

      syncReaderUI();

      toast(
        i >= 0
          ? 'Bookmark removed.'
          : 'Page bookmarked.'
      );
    }
  );

  $('moreBtn').addEventListener('click', () => {
    toast(
      'Tip: use ← and → keys or swipe the pages to turn them.'
    );
  });

  // Sidebar

  $('menuBtn').addEventListener('click', () => {
    $('sidebar').classList.toggle('open');
  });

  $('libraryNav').addEventListener(
    'click',
    showLibrary
  );

  $('recentNav').addEventListener('click', () => {
    books.sort(
      (a, b) => (b.lastOpened || 0) -
        (a.lastOpened || 0)
    );

    renderLibrary();

    $('collectionTitle').textContent =
      'Recently read';

    $('sidebar').classList.remove('open');
  });

  // Keyboard navigation

  document.addEventListener('keydown', e => {
    if ($('readerView').hidden) return;

    if (e.key === 'ArrowRight') {
      flipBook?.flipNext();
    }

    if (e.key === 'ArrowLeft') {
      flipBook?.flipPrev();
    }

    if (
      e.key === 'Escape' &&
      document.fullscreenElement
    ) {
      document.exitFullscreen?.();
    }
  });

  // Responsive rebuild

  let resizeTimer;

  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);

    resizeTimer = setTimeout(() => {
      if (currentBook && pdfDoc) {
        rebuildAtZoom();
      }
    }, 350);
  });

  // Initialize application

  async function init() {
    try {
      if (window.pdfjsLib) {
        pdfjsLib.GlobalWorkerOptions.workerSrc =
          'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      }

      await openDB();

      books = await getAll();

      books.sort(
        (a, b) =>
          (b.lastOpened || b.createdAt) -
          (a.lastOpened || a.createdAt)
      );

      renderLibrary();

      if (
        'serviceWorker' in navigator &&
        location.protocol.startsWith('http')
      ) {
        navigator.serviceWorker
          .register('./sw.js')
          .catch(() => {});
      }

    } catch (e) {
      console.error(e);

      toast(
        'Local library storage is unavailable in this browser.'
      );
    }
  }

  init();

})();

