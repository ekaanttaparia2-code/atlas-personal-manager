class AtlasWorkspaceApp {
  constructor() {
    this.state = {
      status: null,
      calendar: { connected: false, events: [] },
      notes: [],
      memories: [],
      news: { headlines: [], updatedAt: '' },
      chat: []
    };

    const now = new Date();
    this.selectedDateKey = null;
    this.viewYear = now.getFullYear();
    this.viewMonth = now.getMonth();

    this.liftedNoteIds = [];
    this.newlyLiftedIds = new Set();
    this.highlightedEventIds = new Set();
    this.pendingAttachments = [];

    this.isSending = false;
    this.activeAbortController = null;
    this.streamTurnState = null;

    this.theme = localStorage.getItem('atlas_theme') || 'paper';
    this.leftCollapsed = localStorage.getItem('atlas_left_collapsed') === 'true';
    this.rightCollapsed = localStorage.getItem('atlas_right_collapsed') === 'true';

    this.applyTheme(this.theme);
    this.bindElements();
    this.applyRailStates();
    this.bindTabs();
    this.bindEvents();
    this.bindSettingsDialog();
    this.bindSetupGate();
    this.renderTodayHeader();
    this.renderMonthGrid();
    this.connectSse();
    this.loadWorkspace();
  }

  bindElements() {
    this.workbench = document.getElementById('workbench');
    this.todayDateLabel = document.getElementById('todayDateLabel');
    this.connDot = document.getElementById('connDot');
    this.connLabel = document.getElementById('connLabel');
    this.popAiStatus = document.getElementById('popAiStatus');
    this.popCalStatus = document.getElementById('popCalStatus');
    this.popTgStatus = document.getElementById('popTgStatus');
    this.btnConnectGoogle = document.getElementById('btnConnectGoogle');

    this.btnThemeToggle = document.getElementById('btnThemeToggle');
    this.btnToggleLeft = document.getElementById('btnToggleLeft');
    this.btnToggleRight = document.getElementById('btnToggleRight');

    this.monthLabel = document.getElementById('monthLabel');
    this.monthGrid = document.getElementById('monthGrid');
    this.calConnectionHint = document.getElementById('calConnectionHint');
    this.calendarList = document.getElementById('calendarList');

    this.notesCountMeta = document.getElementById('notesCountMeta');
    this.memoryCountMeta = document.getElementById('memoryCountMeta');
    this.activeNotesBoard = document.getElementById('activeNotesBoard');
    this.tuckedNotesHeader = document.getElementById('tuckedNotesHeader');
    this.tuckedNotesList = document.getElementById('tuckedNotesList');
    this.memoryList = document.getElementById('memoryList');

    this.todaySummaryText = document.getElementById('todaySummaryText');
    this.newsUpdatedMeta = document.getElementById('newsUpdatedMeta');
    this.newsList = document.getElementById('newsList');

    this.centerDropZone = document.getElementById('centerDropZone');
    this.chatMessages = document.getElementById('chatMessages');
    this.attachmentTray = document.getElementById('attachmentTray');
    this.fileInput = document.getElementById('fileInput');
    this.btnAttach = document.getElementById('btnAttach');
    this.chatForm = document.getElementById('chatForm');
    this.chatInput = document.getElementById('chatInput');
    this.btnSend = document.getElementById('btnSend');
    this.iconSend = document.getElementById('iconSend');
    this.iconStop = document.getElementById('iconStop');
    this.exportPopover = document.getElementById('exportPopover');

    this.settingsDialog = document.getElementById('settingsDialog');
    this.settingsForm = document.getElementById('settingsForm');
    this.setTimezone = document.getElementById('setTimezone');
    this.setNewsTopics = document.getElementById('setNewsTopics');
    this.settingsDesktopGroup = document.getElementById('settingsDesktopGroup');
    this.setOpenAtLogin = document.getElementById('setOpenAtLogin');
    this.setMinimizeToTray = document.getElementById('setMinimizeToTray');
    this.shortcutStatus = document.getElementById('shortcutStatus');
    this.setGeminiStatus = document.getElementById('setGeminiStatus');
    this.setGeminiKey = document.getElementById('setGeminiKey');
    this.setGoogleStatus = document.getElementById('setGoogleStatus');
    this.btnSettingsGoogleConnect = document.getElementById('btnSettingsGoogleConnect');
    this.btnSettingsGoogleDisconnect = document.getElementById('btnSettingsGoogleDisconnect');
    this.setTelegramEnabled = document.getElementById('setTelegramEnabled');
    this.setTelegramOwnerId = document.getElementById('setTelegramOwnerId');
    this.setTelegramToken = document.getElementById('setTelegramToken');
    this.settingsSaveStatus = document.getElementById('settingsSaveStatus');

    this.setupGateDialog = document.getElementById('setupGateDialog');
    this.setupGateForm = document.getElementById('setupGateForm');
    this.gateGeminiKey = document.getElementById('gateGeminiKey');
    this.gateTimezone = document.getElementById('gateTimezone');
    this.gateStatus = document.getElementById('gateStatus');
  }

  applyTheme(theme) {
    this.theme = theme === 'dusk' ? 'dusk' : 'paper';
    if (this.theme === 'dusk') {
      document.documentElement.setAttribute('data-theme', 'dusk');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    localStorage.setItem('atlas_theme', this.theme);
    const btn = document.getElementById('btnThemeToggle');
    if (btn) btn.textContent = this.theme === 'dusk' ? 'Paper' : 'Dusk';
  }

  applyRailStates() {
    if (!this.workbench) return;
    this.workbench.classList.toggle('is-left-collapsed', this.leftCollapsed);
    this.workbench.classList.toggle('is-right-collapsed', this.rightCollapsed);
    this.btnToggleLeft?.classList.toggle('is-off', this.leftCollapsed);
    this.btnToggleRight?.classList.toggle('is-off', this.rightCollapsed);
  }

  setSendingState(sending) {
    this.isSending = Boolean(sending);
    if (this.btnSend) {
      this.btnSend.classList.toggle('is-stopping', this.isSending);
      this.btnSend.type = this.isSending ? 'button' : 'submit';
      this.btnSend.title = this.isSending ? 'Stop response' : 'Send message';
      this.btnSend.setAttribute('aria-label', this.isSending ? 'Stop response' : 'Send message');
    }
    if (this.iconSend) this.iconSend.hidden = this.isSending;
    if (this.iconStop) this.iconStop.hidden = !this.isSending;
    if (this.chatInput) {
      this.chatInput.placeholder = this.isSending
        ? 'Atlas is responding... (press Stop to cancel)'
        : 'Message Atlas, or drop a PDF / photo here...';
    }
  }

  bindTabs() {
    const setupTabGroup = (tabIds, panelIds) => {
      const tabs = tabIds.map(id => document.getElementById(id)).filter(Boolean);
      const panels = panelIds.map(id => document.getElementById(id)).filter(Boolean);
      const tablist = tabs[0]?.closest('[role="tablist"]');
      const select = (idx) => {
        if (tablist) tablist.setAttribute('data-active-index', String(idx));
        tabs.forEach((tab, i) => {
          const active = i === idx;
          tab.setAttribute('aria-selected', String(active));
          if (panels[i]) panels[i].hidden = !active;
        });
      };
      tabs.forEach((tab, idx) => {
        tab.addEventListener('click', () => select(idx));
        tab.addEventListener('keydown', (e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault();
            const next = e.key === 'ArrowRight' ? (idx + 1) % tabs.length : (idx - 1 + tabs.length) % tabs.length;
            select(next);
            tabs[next].focus();
          }
        });
      });
    };

    setupTabGroup(['tabCalendar', 'tabNotes'], ['panelCalendar', 'panelNotes']);

    document.querySelectorAll('.mobile-nav-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-pane');
        document.querySelectorAll('.mobile-nav-btn').forEach(b => b.classList.toggle('is-active', b === btn));
        document.querySelectorAll('.pane').forEach(p => {
          p.classList.toggle('is-mobile-active', p.getAttribute('data-pane-name') === target);
        });
      });
    });
  }

  bindEvents() {
    this.btnThemeToggle?.addEventListener('click', () => {
      this.applyTheme(this.theme === 'dusk' ? 'paper' : 'dusk');
    });

    this.btnToggleLeft?.addEventListener('click', () => {
      this.leftCollapsed = !this.leftCollapsed;
      localStorage.setItem('atlas_left_collapsed', String(this.leftCollapsed));
      this.applyRailStates();
    });

    this.btnToggleRight?.addEventListener('click', () => {
      this.rightCollapsed = !this.rightCollapsed;
      localStorage.setItem('atlas_right_collapsed', String(this.rightCollapsed));
      this.applyRailStates();
    });

    // Month Navigation (< Today >)
    document.getElementById('btnPrevMonth')?.addEventListener('click', () => {
      this.viewMonth--;
      if (this.viewMonth < 0) {
        this.viewMonth = 11;
        this.viewYear--;
      }
      this.renderMonthGrid();
    });

    document.getElementById('btnNextMonth')?.addEventListener('click', () => {
      this.viewMonth++;
      if (this.viewMonth > 11) {
        this.viewMonth = 0;
        this.viewYear++;
      }
      this.renderMonthGrid();
    });

    document.getElementById('btnTodayMonth')?.addEventListener('click', () => {
      const today = new Date();
      this.viewYear = today.getFullYear();
      this.viewMonth = today.getMonth();
      this.selectedDateKey = null;
      this.renderMonthGrid();
      this.renderCalendar();
    });

    this.exportPopover?.querySelectorAll('a.export-link').forEach(link => {
      link.addEventListener('click', () => {
        if (typeof this.exportPopover.hidePopover === 'function') {
          this.exportPopover.hidePopover();
        }
      });
    });

    // File Upload / Drag & Drop / Paste
    this.btnAttach?.addEventListener('click', () => this.fileInput?.click());
    document.getElementById('btnTriggerUploadPrompt')?.addEventListener('click', () => this.fileInput?.click());

    this.fileInput?.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      await this.queueFiles(files);
      e.target.value = '';
    });

    this.centerDropZone?.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.centerDropZone.classList.add('is-drag-over');
    });
    this.centerDropZone?.addEventListener('dragleave', () => {
      this.centerDropZone.classList.remove('is-drag-over');
    });
    this.centerDropZone?.addEventListener('drop', async (e) => {
      e.preventDefault();
      this.centerDropZone.classList.remove('is-drag-over');
      const files = Array.from(e.dataTransfer?.files || []);
      await this.queueFiles(files);
    });

    this.chatInput?.addEventListener('paste', async (e) => {
      const items = Array.from(e.clipboardData?.items || []);
      const files = items.filter(item => item.kind === 'file').map(item => item.getAsFile()).filter(Boolean);
      if (files.length > 0) await this.queueFiles(files);
    });

    // Send / Stop Handler (prevents overlapping messages!)
    this.btnSend?.addEventListener('click', (e) => {
      if (this.isSending) {
        e.preventDefault();
        this.activeAbortController?.abort();
      }
    });

    this.chatForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      if (this.isSending) return;
      const text = this.chatInput.value.trim();
      if (!text && this.pendingAttachments.length === 0) return;
      this.chatInput.value = '';
      this.autoResizeInput();
      const attachments = [...this.pendingAttachments];
      this.pendingAttachments = [];
      this.renderAttachmentTray();
      this.sendChatMessage(text, attachments);
    });

    this.chatInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (this.isSending) return;
        this.chatForm?.requestSubmit();
      }
    });
    this.chatInput?.addEventListener('input', () => this.autoResizeInput());

    document.querySelectorAll('[data-prompt]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (this.isSending) return;
        const p = btn.getAttribute('data-prompt') || '';
        if (p) this.sendChatMessage(p);
      });
    });

    const triggerBrief = () => {
      if (this.isSending) return;
      this.sendChatMessage("Give me a concise daily brief covering today's schedule and the top summarized headlines (no emojis).");
    };
    document.getElementById('btnMorningBrief')?.addEventListener('click', triggerBrief);
    document.getElementById('btnDigestInChat')?.addEventListener('click', triggerBrief);

    document.getElementById('btnClearChat')?.addEventListener('click', async () => {
      if (this.isSending) this.activeAbortController?.abort();
      await fetch('/api/chat/clear', { method: 'POST' });
      this.state.chat = [];
      this.renderChat();
    });

    this.btnConnectGoogle?.addEventListener('click', () => {
      window.open('/api/google/connect', '_blank', 'width=540,height=680');
    });
    window.addEventListener('message', (e) => {
      if (e.data?.type === 'atlas-google-connected') this.loadWorkspace();
    });

    document.getElementById('btnRefreshNews')?.addEventListener('click', async () => {
      const res = await fetch('/api/news?refresh=true');
      if (res.ok) {
        this.state.news = await res.json();
        this.renderDailyBrief();
      }
    });
  }

  async queueFiles(files) {
    for (const file of files) {
      if (this.pendingAttachments.length >= 4) break;
      const mime = (file.type || '').toLowerCase();
      if (mime !== 'application/pdf' && !mime.startsWith('image/')) continue;
      if (file.size > 12 * 1024 * 1024) continue;
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      this.pendingAttachments.push({
        name: file.name || (mime === 'application/pdf' ? 'document.pdf' : 'photo.png'),
        mimeType: mime,
        sizeKb: Math.max(1, Math.round(file.size / 1024)),
        dataBase64: btoa(bin)
      });
    }
    this.renderAttachmentTray();
  }

  renderAttachmentTray() {
    if (!this.attachmentTray) return;
    this.attachmentTray.replaceChildren();
    if (this.pendingAttachments.length === 0) {
      this.attachmentTray.hidden = true;
      return;
    }
    this.attachmentTray.hidden = false;
    this.pendingAttachments.forEach((att, idx) => {
      const chip = document.createElement('span');
      chip.className = 'att-chip';
      const label = document.createElement('span');
      label.textContent = `${att.name} (${att.sizeKb} KB)`;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'att-chip-remove';
      rm.textContent = 'x';
      rm.setAttribute('aria-label', `Remove ${att.name}`);
      rm.addEventListener('click', () => {
        this.pendingAttachments.splice(idx, 1);
        this.renderAttachmentTray();
      });
      chip.append(label, rm);
      this.attachmentTray.appendChild(chip);
    });
  }

  highlightEvent(id) {
    this.highlightedEventIds.add(id);
    setTimeout(() => {
      this.highlightedEventIds.delete(id);
      this.renderCalendar();
    }, 1500);
  }

  liftNoteSheet(noteId, switchTab = false) {
    if (!noteId) return;
    this.liftedNoteIds = [noteId, ...this.liftedNoteIds.filter(id => id !== noteId)].slice(0, 2);
    this.newlyLiftedIds.add(noteId);
    setTimeout(() => this.newlyLiftedIds.delete(noteId), 600);
    if (switchTab) document.getElementById('tabNotes')?.click();
    this.renderNotesAndMemories();
  }

  autoResizeInput() {
    if (!this.chatInput) return;
    this.chatInput.style.height = 'auto';
    const next = Math.min(136, this.chatInput.scrollHeight);
    this.chatInput.style.height = `${next}px`;
    this.chatInput.style.overflowY = this.chatInput.scrollHeight > 136 ? 'auto' : 'hidden';
  }

  toDateKey(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  formatTimeShort(iso) {
    if (!iso) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return 'All day';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  formatDateTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  getGreetingPhrase() {
    const hr = new Date().getHours();
    if (hr < 12) return 'Good morning';
    if (hr < 17) return 'Good afternoon';
    return 'Good evening';
  }

  renderTodayHeader() {
    if (this.todayDateLabel) {
      this.todayDateLabel.textContent = new Date().toLocaleDateString([], {
        weekday: 'short',
        month: 'short',
        day: 'numeric'
      });
    }
  }

  renderMonthGrid() {
    if (!this.monthGrid || !this.monthLabel) return;
    const firstOfMonth = new Date(this.viewYear, this.viewMonth, 1);
    this.monthLabel.textContent = firstOfMonth.toLocaleDateString([], {
      month: 'long',
      year: 'numeric'
    });

    const events = this.state.calendar?.events || [];
    const eventsByDate = new Map();
    for (const ev of events) {
      const key = (ev.start || '').slice(0, 10);
      if (!key) continue;
      if (!eventsByDate.has(key)) eventsByDate.set(key, []);
      eventsByDate.get(key).push(ev);
    }
    const todayKey = this.toDateKey(new Date());

    // Monday-first grid offset (0..6)
    const startOffset = (firstOfMonth.getDay() + 6) % 7;
    const gridStart = new Date(this.viewYear, this.viewMonth, 1 - startOffset);

    this.monthGrid.replaceChildren();
    for (let i = 0; i < 42; i++) {
      const d = new Date(gridStart);
      d.setDate(gridStart.getDate() + i);
      const key = this.toDateKey(d);
      const isCurrentMonth = d.getMonth() === this.viewMonth;

      // Skip trailing 6th week if entirely next month
      if (i >= 35 && !isCurrentMonth && i === 35) break;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cal-day';
      if (!isCurrentMonth) btn.classList.add('is-outside');
      if (key === todayKey) btn.classList.add('is-today');
      if (this.selectedDateKey && key === this.selectedDateKey) btn.classList.add('is-selected');

      const num = document.createElement('span');
      num.className = 'cal-day-num';
      num.textContent = String(d.getDate());
      btn.appendChild(num);

      const dayEvents = eventsByDate.get(key) || [];
      if (dayEvents.length > 0) {
        btn.title = dayEvents.map(e => `${this.formatTimeShort(e.start)} ${e.summary}`).join('\n');
        const list = document.createElement('div');
        list.className = 'cal-day-items';

        for (const ev of dayEvents.slice(0, 2)) {
          const pill = document.createElement('span');
          pill.className = 'cal-day-pill';
          if (/\b(exam|test|quiz|midterm|final|viva|deadline)\b/i.test(ev.summary || '')) {
            pill.classList.add('is-exam');
          }
          pill.textContent = this.formatCompactEventLabel(ev.summary);
          list.appendChild(pill);
        }

        if (dayEvents.length > 2) {
          const more = document.createElement('span');
          more.className = 'cal-day-more';
          more.textContent = `+${dayEvents.length - 2} more`;
          list.appendChild(more);
        }

        btn.appendChild(list);
      }

      btn.addEventListener('click', () => {
        this.selectedDateKey = this.selectedDateKey === key ? null : key;
        this.renderMonthGrid();
        this.renderCalendar();
      });

      this.monthGrid.appendChild(btn);
    }
  }

  connectSse() {
    const es = new EventSource('/api/events');
    es.addEventListener('workspace:sync', (evt) => {
      try {
        const effects = JSON.parse(evt.data || '{}');
        if (Array.isArray(effects.relevantNoteIds) && effects.relevantNoteIds.length > 0) {
          for (const id of effects.relevantNoteIds) {
            this.liftedNoteIds = [id, ...this.liftedNoteIds.filter(x => x !== id)].slice(0, 2);
            this.newlyLiftedIds.add(id);
          }
        }
      } catch {}
      this.loadWorkspace();
    });
  }

  async loadWorkspace() {
    try {
      const res = await fetch('/api/workspace');
      if (!res.ok) return;
      this.state = await res.json();
      this.renderStatus();
      this.renderMonthGrid();
      this.renderCalendar();
      this.renderNotesAndMemories();
      this.renderDailyBrief();
      if (!this.isSending) this.renderChat();
    } catch (err) {
      console.warn('[Atlas] Workspace load failed:', err);
    }
  }

  async refreshCalendar() {
    const res = await fetch('/api/calendar');
    if (res.ok) {
      this.state.calendar = await res.json();
      this.renderMonthGrid();
      this.renderCalendar();
      this.renderDailyBrief();
    }
  }

  async refreshNotesAndMemory() {
    const [notesRes, memRes] = await Promise.all([fetch('/api/notes'), fetch('/api/memory')]);
    if (notesRes.ok) this.state.notes = (await notesRes.json()).notes || [];
    if (memRes.ok) this.state.memories = (await memRes.json()).memories || [];
    this.renderNotesAndMemories();
    this.renderDailyBrief();
  }

  renderStatus() {
    const st = this.state.status;
    if (!st) return;
    const hasAi = Boolean(st.providers?.gemini);
    const calOk = Boolean(st.googleCalendar?.connected);
    const tgOk = Boolean(st.telegramRunning);

    if (this.connDot) this.connDot.classList.toggle('is-ok', hasAi || tgOk);
    if (this.connLabel) {
      this.connLabel.textContent = tgOk ? 'Telegram synced' : (hasAi ? 'Gemini ready' : 'Offline');
    }
    if (this.popAiStatus) this.popAiStatus.textContent = hasAi ? 'Gemini' : 'Offline';
    if (this.popCalStatus) this.popCalStatus.textContent = calOk ? (st.googleCalendar.email || 'Connected') : 'Local';
    if (this.popTgStatus) this.popTgStatus.textContent = tgOk ? 'Synced' : 'Off';
    if (this.btnConnectGoogle) this.btnConnectGoogle.textContent = calOk ? 'Reconnect' : 'Connect Google';

    if (!hasAi && this.setupGateDialog && !this.setupGateDialog.open && !this.settingsDialog?.open) {
      this.openSetupGate();
    } else if (hasAi && this.setupGateDialog?.open) {
      this.setupGateDialog.close();
    }
  }

  renderCalendar() {
    if (!this.calendarList) return;
    const cal = this.state.calendar || { connected: false, events: [] };
    if (this.calConnectionHint) {
      this.calConnectionHint.textContent = cal.connected ? 'Google' : 'Local';
    }

    const todayKey = this.toDateKey(new Date());
    const allEvents = Array.isArray(cal.events) ? cal.events : [];
    const upcomingEvents = allEvents.filter(ev => (ev.start || '').slice(0, 10) >= todayKey);
    const listToShow = this.selectedDateKey
      ? allEvents.filter(ev => (ev.start || '').startsWith(this.selectedDateKey))
      : upcomingEvents;

    this.calendarList.replaceChildren();
    if (listToShow.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-hint';
      empty.textContent = this.selectedDateKey
        ? 'Nothing on this date. Click the date again to show all upcoming.'
        : 'Drop a timetable PDF or message Atlas to populate upcoming dates.';
      this.calendarList.appendChild(empty);
      return;
    }

    for (const ev of listToShow) {
      const row = document.createElement('div');
      row.className = 'hl-row';
      if (this.highlightedEventIds.has(ev.id)) row.classList.add('is-highlighted');
      if (this.selectedDateKey && (ev.start || '').startsWith(this.selectedDateKey)) {
        row.classList.add('is-date-focus');
      }

      const timeCol = document.createElement('div');
      timeCol.className = 'hl-time-col';
      timeCol.textContent = this.selectedDateKey ? this.formatTimeShort(ev.start) : this.formatDateTime(ev.start);

      const main = document.createElement('div');
      main.className = 'hl-main';
      const title = document.createElement('div');
      title.className = 'hl-title';
      title.textContent = ev.summary || '(Untitled event)';
      main.appendChild(title);
      if (ev.location) {
        const sub = document.createElement('div');
        sub.className = 'hl-sub';
        sub.textContent = ev.location;
        main.appendChild(sub);
      }

      const actions = document.createElement('div');
      actions.className = 'hl-row-actions';
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn-link-muted';
      del.textContent = 'Remove';
      del.addEventListener('click', async () => {
        await fetch(`/api/calendar/${encodeURIComponent(ev.id)}`, { method: 'DELETE' });
        await this.refreshCalendar();
      });
      actions.appendChild(del);

      row.append(timeCol, main, actions);
      this.calendarList.appendChild(row);
    }
  }

  renderNotesAndMemories() {
    const allNotes = this.state.notes || [];
    const memories = this.state.memories || [];

    if (this.notesCountMeta) this.notesCountMeta.textContent = String(allNotes.length);
    if (this.memoryCountMeta) this.memoryCountMeta.textContent = String(memories.length);

    const activeIds = new Set(this.liftedNoteIds);
    const liftedNotes = [];
    for (const id of this.liftedNoteIds) {
      const found = allNotes.find(n => n.id === id);
      if (found && liftedNotes.length < 2) liftedNotes.push(found);
    }
    for (const n of allNotes) {
      if (liftedNotes.length >= 2) break;
      if (n.pinned && !activeIds.has(n.id)) {
        liftedNotes.push(n);
        activeIds.add(n.id);
      }
    }
    if (liftedNotes.length === 0 && allNotes.length > 0) {
      liftedNotes.push(allNotes[0]);
      activeIds.add(allNotes[0].id);
    }
    const tuckedNotes = allNotes.filter(n => !liftedNotes.some(l => l.id === n.id));

    if (this.activeNotesBoard) {
      this.activeNotesBoard.replaceChildren();
      if (liftedNotes.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-hint';
        empty.textContent = 'Text Atlas or drop a PDF / photo to save notes automatically.';
        this.activeNotesBoard.appendChild(empty);
      } else {
        liftedNotes.forEach((n, idx) => {
          const sheet = document.createElement('article');
          sheet.className = `sticky-sheet tone-${idx % 3}`;
          sheet.setAttribute('data-note-id', n.id);
          if (this.newlyLiftedIds.has(n.id)) sheet.classList.add('is-newly-lifted');

          const top = document.createElement('div');
          top.className = 'sheet-top';

          const titleEl = document.createElement('h3');
          titleEl.className = 'sheet-title-text';
          titleEl.style.margin = '0';
          titleEl.textContent = n.title;

          const del = document.createElement('button');
          del.type = 'button';
          del.className = 'btn-link-muted';
          del.textContent = 'x';
          del.title = 'Delete note';
          del.addEventListener('click', async () => {
            await fetch(`/api/notes/${encodeURIComponent(n.id)}`, { method: 'DELETE' });
            await this.refreshNotesAndMemory();
          });
          top.append(titleEl, del);

          const bodyEl = document.createElement('div');
          bodyEl.className = 'sheet-body-text';
          bodyEl.textContent = n.content;

          const foot = document.createElement('div');
          foot.className = 'sheet-foot';
          const stamp = document.createElement('span');
          stamp.textContent = (n.tags && n.tags.length > 0) ? n.tags.join(' · ') : (n.pinned ? 'Pinned' : 'Saved by Atlas');
          const pinBtn = document.createElement('button');
          pinBtn.type = 'button';
          pinBtn.className = 'btn-link';
          pinBtn.textContent = n.pinned ? 'Unpin' : 'Pin';
          pinBtn.addEventListener('click', async () => {
            n.pinned = !n.pinned;
            await fetch('/api/notes', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: n.id, title: n.title, content: n.content, pinned: n.pinned })
            });
            await this.refreshNotesAndMemory();
          });

          foot.append(stamp, pinBtn);
          sheet.append(top, bodyEl, foot);
          this.activeNotesBoard.appendChild(sheet);
        });
      }
    }

    if (this.tuckedNotesHeader && this.tuckedNotesList) {
      this.tuckedNotesHeader.hidden = tuckedNotes.length === 0;
      this.tuckedNotesList.replaceChildren();
      for (const n of tuckedNotes) {
        const strip = document.createElement('button');
        strip.type = 'button';
        strip.className = 'tucked-note';
        const title = document.createElement('span');
        title.className = 'tucked-title';
        title.textContent = n.title;
        const preview = document.createElement('span');
        preview.className = 'tucked-preview';
        preview.textContent = n.content;
        strip.append(title, preview);
        strip.addEventListener('click', () => this.liftNoteSheet(n.id, false));
        this.tuckedNotesList.appendChild(strip);
      }
    }

    if (this.memoryList) {
      this.memoryList.replaceChildren();
      if (memories.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-hint';
        empty.textContent = 'Office hours, routines, and details appear here.';
        this.memoryList.appendChild(empty);
      } else {
        for (const m of memories) {
          const row = document.createElement('div');
          row.className = 'hl-row';
          const main = document.createElement('div');
          main.className = 'hl-main';
          const title = document.createElement('div');
          title.className = 'hl-title';
          title.textContent = m.key.replace(/_/g, ' ');
          const sub = document.createElement('div');
          sub.className = 'hl-sub';
          sub.textContent = m.value;
          main.append(title, sub);

          const actions = document.createElement('div');
          actions.className = 'hl-row-actions';
          const del = document.createElement('button');
          del.type = 'button';
          del.className = 'btn-link-muted';
          del.textContent = 'Forget';
          del.addEventListener('click', async () => {
            await fetch(`/api/memory/${encodeURIComponent(m.key)}`, { method: 'DELETE' });
            await this.refreshNotesAndMemory();
          });
          actions.appendChild(del);
          row.append(main, actions);
          this.memoryList.appendChild(row);
        }
      }
    }
  }

  renderDailyBrief() {
    const todayKey = this.toDateKey(new Date());
    const events = this.state.calendar?.events || [];
    const todayEvents = events.filter(ev => (ev.start || '').startsWith(todayKey));
    const notesCount = (this.state.notes || []).length;
    const newsData = this.state.news || { headlines: [] };
    const headlines = Array.isArray(newsData.headlines) ? newsData.headlines : [];

    if (this.todaySummaryText) {
      const schedPart = todayEvents.length > 0
        ? `${todayEvents.length} event${todayEvents.length === 1 ? '' : 's'} today (next: ${todayEvents[0].summary} at ${this.formatTimeShort(todayEvents[0].start)}).`
        : 'Your schedule is clear today.';
      const notesPart = notesCount > 0 ? ` ${notesCount} sticky sheet${notesCount === 1 ? '' : 's'} saved.` : '';
      this.todaySummaryText.textContent = `${schedPart}${notesPart} Click any summarized headline below to pull out takeaways in chat.`;
    }

    if (this.newsUpdatedMeta) {
      this.newsUpdatedMeta.textContent = headlines.length > 0 ? `${headlines.length} summarized` : 'Click to explore';
    }

    if (!this.newsList) return;
    this.newsList.replaceChildren();
    if (headlines.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-hint';
      empty.textContent = 'Could not load headlines yet. Click Refresh.';
      this.newsList.appendChild(empty);
      return;
    }

    for (const h of headlines) {
      const row = document.createElement('div');
      row.className = 'hl-row headline-click-row';
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.title = 'Click to unpack takeaways in chat';

      const unpack = () => {
        if (this.isSending) return;
        this.sendChatMessage(
          `Summarize the key takeaways from this headline concisely (no emojis): "${h.title}" (${h.source})`
        );
      };
      row.addEventListener('click', unpack);
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          unpack();
        }
      });

      const main = document.createElement('div');
      main.className = 'hl-main';
      const title = document.createElement('div');
      title.className = 'hl-title';
      title.textContent = h.title;
      main.appendChild(title);

      if (h.summary) {
        const snippet = document.createElement('div');
        snippet.className = 'headline-summary-snippet';
        snippet.textContent = h.summary;
        main.appendChild(snippet);
      }

      const sub = document.createElement('div');
      sub.className = 'hl-sub';
      sub.textContent = `${h.source} · Click to unpack`;
      main.appendChild(sub);

      const actions = document.createElement('div');
      actions.className = 'hl-row-actions';
      const sourceLink = document.createElement('a');
      sourceLink.className = 'btn-tiny';
      sourceLink.href = h.link;
      sourceLink.target = '_blank';
      sourceLink.rel = 'noopener noreferrer';
      sourceLink.textContent = 'Source';
      sourceLink.addEventListener('click', (e) => e.stopPropagation());
      actions.appendChild(sourceLink);

      row.append(main, actions);
      this.newsList.appendChild(row);
    }
  }

  appendFormattedText(container, text) {
    const lines = String(text || '').split(/\r?\n/);
    let currentList = null;

    const appendInline = (parent, line) => {
      const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
      for (const part of parts) {
        if (!part) continue;
        if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
          const strong = document.createElement('strong');
          strong.textContent = part.slice(2, -2);
          parent.appendChild(strong);
        } else if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
          const code = document.createElement('code');
          code.textContent = part.slice(1, -1);
          parent.appendChild(code);
        } else {
          parent.appendChild(document.createTextNode(part));
        }
      }
    };

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) {
        currentList = null;
        continue;
      }
      if (/^[-*•]\s+/.test(trimmed)) {
        if (!currentList) {
          currentList = document.createElement('ul');
          container.appendChild(currentList);
        }
        const li = document.createElement('li');
        appendInline(li, trimmed.replace(/^[-*•]\s+/, ''));
        currentList.appendChild(li);
      } else {
        currentList = null;
        const p = document.createElement('p');
        appendInline(p, trimmed);
        container.appendChild(p);
      }
    }
  }

  renderChat() {
    if (!this.chatMessages) return;
    this.chatMessages.replaceChildren();
    const history = this.state.chat || [];

    if (history.length === 0 && !this.streamTurnState) {
      const hero = document.createElement('div');
      hero.className = 'empty-hero';
      const title = document.createElement('h2');
      title.className = 'empty-hero-title';
      title.textContent = this.getGreetingPhrase();
      const sub = document.createElement('p');
      sub.className = 'empty-hero-sub';
      sub.textContent = "Drop a PDF timetable or photo, organize your month on the left, or click a headline on the right.";
      hero.append(title, sub);
      this.chatMessages.appendChild(hero);
      return;
    }

    for (const turn of history) {
      const wrap = document.createElement('article');
      wrap.className = `chat-msg ${turn.role === 'user' ? 'is-user' : 'is-assistant'}`;

      if (turn.role === 'user') {
        if (Array.isArray(turn.attachmentNames) && turn.attachmentNames.length > 0) {
          const attRow = document.createElement('div');
          attRow.className = 'msg-att-row';
          for (const fname of turn.attachmentNames) {
            const tag = document.createElement('span');
            tag.className = 'msg-att-tag';
            tag.textContent = `Attached: ${fname}`;
            attRow.appendChild(tag);
          }
          wrap.appendChild(attRow);
        }

        const pill = document.createElement('div');
        pill.className = 'msg-user-pill';
        pill.textContent = turn.content;
        wrap.appendChild(pill);
        if (turn.source === 'telegram') {
          const meta = document.createElement('div');
          meta.className = 'msg-timestamp';
          meta.textContent = `via Telegram · ${this.formatTimeShort(turn.timestamp)}`;
          wrap.appendChild(meta);
        }
      } else {
        const body = document.createElement('div');
        body.className = 'msg-assistant-body';
        this.appendFormattedText(body, turn.content);
        wrap.appendChild(body);

        const footer = document.createElement('div');
        footer.className = 'msg-footer';

        if (Array.isArray(turn.actions)) {
          for (const a of turn.actions) {
            const chip = document.createElement('span');
            chip.className = 'action-chip';
            chip.textContent = a;
            footer.appendChild(chip);
          }
        }

        const ts = document.createElement('span');
        ts.className = 'msg-timestamp';
        ts.textContent = turn.source === 'telegram'
          ? `Telegram · ${this.formatTimeShort(turn.timestamp)}`
          : this.formatTimeShort(turn.timestamp);
        footer.appendChild(ts);

        const tools = document.createElement('span');
        tools.className = 'msg-tools';

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'btn-tiny';
        saveBtn.textContent = 'Pin note';
        saveBtn.addEventListener('click', async () => {
          const firstLine = turn.content.split(/\r?\n/)[0].replace(/[*`#]/g, '').slice(0, 42) || 'Saved Reply';
          const res = await fetch('/api/notes', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: firstLine, content: turn.content, pinned: true })
          });
          if (res.ok) {
            const data = await res.json();
            if (data.note?.id) this.liftNoteSheet(data.note.id, true);
            await this.refreshNotesAndMemory();
          }
        });

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'btn-tiny';
        copyBtn.textContent = 'Copy';
        copyBtn.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(turn.content);
            copyBtn.textContent = 'Copied';
            setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1200);
          } catch {}
        });

        tools.append(saveBtn, copyBtn);
        footer.appendChild(tools);
        wrap.appendChild(footer);
      }

      this.chatMessages.appendChild(wrap);
    }

    // Live streaming / thinking assistant bubble while turn is active
    if (this.streamTurnState) {
      const wrap = document.createElement('article');
      wrap.className = 'chat-msg is-assistant';
      if (this.streamTurnState.text) {
        const body = document.createElement('div');
        body.className = 'msg-assistant-body';
        this.appendFormattedText(body, this.streamTurnState.text);
        wrap.appendChild(body);
      } else {
        const status = document.createElement('div');
        status.className = 'thinking-status';
        status.textContent = this.streamTurnState.status || 'Atlas is thinking...';
        wrap.appendChild(status);
      }
      this.chatMessages.appendChild(wrap);
    }

    this.chatMessages.scrollTop = this.chatMessages.scrollHeight;
  }

  async sendChatMessage(text, attachments = []) {
    if (this.isSending) return;
    if (!this.state.status?.providers?.gemini) {
      this.openSetupGate();
      return;
    }
    const clean = (text || '').trim() || (attachments.length > 0 ? 'Read the attached file and organize any timetable events, office details, or notes for me.' : '');
    if (!clean) return;

    this.activeAbortController = new AbortController();
    this.setSendingState(true);
    this.streamTurnState = { status: attachments.length > 0 ? 'Reading attachment...' : 'Atlas is thinking...', text: '' };

    this.state.chat = [
      ...(this.state.chat || []),
      {
        role: 'user',
        content: clean,
        source: 'web',
        attachmentNames: attachments.map(a => a.name),
        timestamp: new Date().toISOString()
      }
    ];
    this.renderChat();

    try {
      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: this.activeAbortController.signal,
        body: JSON.stringify({
          message: clean,
          attachments: attachments.map(a => ({
            name: a.name,
            mimeType: a.mimeType,
            dataBase64: a.dataBase64
          }))
        })
      });

      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = 'message';
      let donePayload = null;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            const raw = line.slice(5).trim();
            if (!raw) continue;
            try {
              const payload = JSON.parse(raw);
              if (currentEvent === 'status' && payload.status) {
                this.streamTurnState = { ...(this.streamTurnState || {}), status: payload.status };
                this.renderChat();
              } else if (currentEvent === 'delta' && payload.delta) {
                this.streamTurnState = {
                  status: '',
                  text: ((this.streamTurnState?.text || '') + payload.delta)
                };
                this.renderChat();
              } else if (currentEvent === 'done') {
                donePayload = payload;
              } else if (currentEvent === 'error') {
                throw new Error(payload.error || 'Stream error');
              }
            } catch (e) {
              if (currentEvent === 'error') throw e;
            }
          }
        }
      }

      this.streamTurnState = null;
      if (donePayload) {
        if (Array.isArray(donePayload.chat)) {
          this.state.chat = donePayload.chat;
        }
        if (Array.isArray(donePayload.sideEffects?.relevantNoteIds)) {
          for (const id of donePayload.sideEffects.relevantNoteIds) {
            this.liftNoteSheet(id, false);
          }
        }
        if (donePayload.sideEffects?.calendarChanged) await this.refreshCalendar();
        if (donePayload.sideEffects?.notesChanged || donePayload.sideEffects?.memoryChanged) await this.refreshNotesAndMemory();
      }
      this.renderChat();
    } catch (err) {
      const partialText = this.streamTurnState?.text || '';
      this.streamTurnState = null;
      if (err?.name === 'AbortError') {
        this.state.chat.push({
          role: 'assistant',
          content: partialText ? `${partialText}\n\n[Stopped]` : 'Response stopped.',
          source: 'system',
          timestamp: new Date().toISOString()
        });
      } else {
        this.state.chat.push({
          role: 'assistant',
          content: err?.message || 'Could not reach the Atlas server.',
          source: 'system',
          timestamp: new Date().toISOString()
        });
      }
      this.renderChat();
    } finally {
      this.activeAbortController = null;
      this.setSendingState(false);
    }
  }

  formatCompactEventLabel(summary) {
    const raw = String(summary || 'Event').trim();
    const cleaned = raw
      .replace(/^(second term|first term|mid[- ]?term|final term|written exam(?: of| in)?|exam(?:ination)?(?: of| in)?)\s*[:\-–—]\s*/i, '')
      .replace(/^written\s+/i, '')
      .trim();
    return cleaned || raw;
  }

  bindSettingsDialog() {
    document.getElementById('btnSettings')?.addEventListener('click', () => {
      this.openSettingsDialog();
    });
    if (!this.settingsDialog) return;

    if (!('closedBy' in HTMLDialogElement.prototype)) {
      this.settingsDialog.addEventListener('click', (event) => {
        if (event.target !== this.settingsDialog) return;
        const rect = this.settingsDialog.getBoundingClientRect();
        const inside = (
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width
        );
        if (!inside) this.settingsDialog.close();
      });
    }

    const closeBtn = document.getElementById('btnCloseSettings');
    const cancelBtn = document.getElementById('btnCancelSettings');
    closeBtn?.addEventListener('click', () => this.settingsDialog.close());
    cancelBtn?.addEventListener('click', () => this.settingsDialog.close());

    this.btnSettingsGoogleConnect?.addEventListener('click', () => {
      window.open('/api/google/connect', '_blank', 'width=540,height=680');
    });

    this.btnSettingsGoogleDisconnect?.addEventListener('click', async () => {
      const res = await fetch('/api/google/disconnect', { method: 'POST' });
      if (res.ok) {
        await this.loadWorkspace();
        await this.openSettingsDialog();
      }
    });

    document.getElementById('btnCreateShortcut')?.addEventListener('click', async () => {
      if (!window.atlasDesktop?.createDesktopShortcut) return;
      if (this.shortcutStatus) this.shortcutStatus.textContent = 'Creating...';
      const out = await window.atlasDesktop.createDesktopShortcut();
      if (this.shortcutStatus) {
        this.shortcutStatus.textContent = out?.ok ? 'Pinned to Desktop' : (out?.error || 'Could not create');
      }
    });

    this.settingsForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (this.settingsSaveStatus) this.settingsSaveStatus.textContent = 'Saving...';

      const payload = {
        timezone: this.setTimezone?.value.trim(),
        newsTopics: this.setNewsTopics?.value.trim(),
        telegramEnabled: Boolean(this.setTelegramEnabled?.checked),
        telegramOwnerId: this.setTelegramOwnerId?.value.trim()
      };
      const nextGem = this.setGeminiKey?.value.trim();
      if (nextGem) payload.geminiApiKey = nextGem;
      const nextTgTok = this.setTelegramToken?.value.trim();
      if (nextTgTok) payload.telegramBotToken = nextTgTok;

      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (window.atlasDesktop?.setDesktopPrefs) {
        await window.atlasDesktop.setDesktopPrefs({
          openAtLogin: Boolean(this.setOpenAtLogin?.checked),
          minimizeToTray: Boolean(this.setMinimizeToTray?.checked)
        });
      }

      if (res.ok) {
        if (this.setGeminiKey) this.setGeminiKey.value = '';
        if (this.setTelegramToken) this.setTelegramToken.value = '';
        if (this.settingsSaveStatus) this.settingsSaveStatus.textContent = 'Saved';
        await this.loadWorkspace();
        setTimeout(() => {
          if (this.settingsDialog.open) this.settingsDialog.close();
        }, 350);
      } else if (this.settingsSaveStatus) {
        this.settingsSaveStatus.textContent = 'Failed to save settings';
      }
    });
  }

  async openSettingsDialog() {
    if (!this.settingsDialog) return;
    if (this.settingsSaveStatus) this.settingsSaveStatus.textContent = '';
    if (this.shortcutStatus) this.shortcutStatus.textContent = '';

    try {
      const res = await fetch('/api/settings');
      if (res.ok) {
        const s = await res.json();
        if (this.setTimezone) this.setTimezone.value = s.timezone || 'Asia/Kolkata';
        if (this.setNewsTopics) this.setNewsTopics.value = Array.isArray(s.newsTopics) ? s.newsTopics.join(', ') : '';
        if (this.setGeminiStatus) {
          this.setGeminiStatus.textContent = s.hasGeminiKey ? `Configured (${s.geminiKeyHint || 'ready'})` : 'Missing key';
        }
        const cal = s.googleCalendar || {};
        if (this.setGoogleStatus) {
          this.setGoogleStatus.textContent = cal.connected
            ? `Connected (${cal.email || 'Primary'})`
            : (cal.configured ? 'Ready to connect' : 'Local mode');
        }
        if (this.btnSettingsGoogleConnect) {
          this.btnSettingsGoogleConnect.textContent = cal.connected ? 'Reconnect' : 'Connect Google';
        }
        if (this.btnSettingsGoogleDisconnect) {
          this.btnSettingsGoogleDisconnect.hidden = !cal.connected;
        }
        if (this.setTelegramEnabled) this.setTelegramEnabled.checked = Boolean(s.telegramEnabled);
        if (this.setTelegramOwnerId) this.setTelegramOwnerId.value = s.telegramOwnerId || '';
      }
    } catch {}

    if (window.atlasDesktop?.isElectron && this.settingsDesktopGroup) {
      this.settingsDesktopGroup.hidden = false;
      try {
        const prefs = await window.atlasDesktop.getDesktopPrefs();
        if (this.setOpenAtLogin) this.setOpenAtLogin.checked = Boolean(prefs?.openAtLogin);
        if (this.setMinimizeToTray) this.setMinimizeToTray.checked = Boolean(prefs?.minimizeToTray);
        const hotkeyEl = document.getElementById('setHotkeyLabel');
        if (hotkeyEl && prefs?.shortcut) hotkeyEl.textContent = prefs.shortcut;
      } catch {}
    }

    if (!this.settingsDialog.open) {
      this.settingsDialog.showModal();
    }
  }

  bindSetupGate() {
    if (!this.setupGateDialog || !this.setupGateForm) return;

    // Prevent Esc dismiss while Gemini API key is still missing
    this.setupGateDialog.addEventListener('cancel', (e) => {
      if (!this.state.status?.providers?.gemini) e.preventDefault();
    });

    this.setupGateForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const key = this.gateGeminiKey?.value.trim() || '';
      if (key.length < 15) {
        if (this.gateStatus) this.gateStatus.textContent = 'Please paste a valid Gemini API key.';
        this.gateGeminiKey?.focus();
        return;
      }

      if (this.gateStatus) this.gateStatus.textContent = 'Saving key...';
      const tz = this.gateTimezone?.value.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';

      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ geminiApiKey: key, timezone: tz })
      });

      if (res.ok) {
        const data = await res.json();
        if (data.hasGeminiKey) {
          if (this.gateGeminiKey) this.gateGeminiKey.value = '';
          await this.loadWorkspace();
          if (this.setupGateDialog.open) this.setupGateDialog.close();
          return;
        }
      }
      if (this.gateStatus) this.gateStatus.textContent = 'Could not save key. Please try again.';
    });
  }

  openSetupGate() {
    if (!this.setupGateDialog || this.setupGateDialog.open) return;
    if (this.gateTimezone && !this.gateTimezone.value) {
      this.gateTimezone.value = this.state.status?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';
    }
    this.setupGateDialog.showModal();
    this.gateGeminiKey?.focus();
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.atlasApp = new AtlasWorkspaceApp();
});
