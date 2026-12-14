/**
 * Client half: the Sculta workbench window.
 *
 * Tab 1 (default) embeds the standalone viewer page served by the Host on
 * 127.0.0.1 — that page owns the 3D canvas, the scene panels and its terminal.
 * Tab 2 is a small console fallback that talks to the Host command instead.
 */
window.__ModuleLoader__.load({
  id: 'dsh-sculta-3d',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    let api = null;

    const C = {
      text: 'var(--dsw-alias-label-primary, #e8eef8)',
      muted: 'var(--dsw-alias-label-secondary, #93a4bd)',
      border: 'var(--dsw-alias-border-l1, rgba(148,163,184,.22))',
      panel: 'var(--dsw-alias-bg-layer-1, #0f1a2d)',
      panel2: 'var(--dsw-alias-bg-layer-2, #142138)',
      brand: 'var(--dsw-alias-brand-primary, #4da3ff)',
    };

    // Default window box used by the reset button.
    const WIN_DEFAULT = { width: 860, height: 620 };

    const sessionId = () => {
      try {
        const mounted = api.sidebarRight.mounted;
        const value = mounted && typeof mounted.getSnapshot === 'function' ? mounted.getSnapshot() : null;
        return typeof value === 'string' ? value : (value && (value.session || value.id)) || null;
      } catch {
        return null;
      }
    };

    const unwrap = (answered) => {
      if (answered && typeof answered === 'object' && 'ok' in answered) {
        if (!answered.ok) throw new Error(answered.error?.message || answered.error?.code || 'remote call failed');
        return answered.value;
      }
      return answered;
    };

    const commandResult = (answered) => {
      if (!answered || typeof answered !== 'object') return answered;
      if (answered.kind) return answered;
      if ('ok' in answered) {
        if (!answered.ok) throw new Error(answered.error?.message || answered.error?.code || 'command failed');
        return answered.value ?? answered.result;
      }
      return answered.value ?? answered.result ?? answered;
    };

    const findCommandResult = (value, depth = 0) => {
      if (!value || depth > 4) return null;
      if (Array.isArray(value)) {
        for (const item of value) {
          const found = findCommandResult(item, depth + 1);
          if (found) return found;
        }
        return null;
      }
      if (typeof value !== 'object') return null;
      if (typeof value.kind === 'string' && 'text' in value) return value;
      for (const key of ['value', 'result', 'content', 'payload']) {
        const found = findCommandResult(value[key], depth + 1);
        if (found) return found;
      }
      return null;
    };

    const readText = async (sid, rel) => {
      const file = unwrap(await api.remote.workspaceFiles.read(sid, rel, {}, new AbortController().signal));
      return String(file?.text ?? '');
    };

    const bytesToUrl = (payload, mime) => {
      const data = payload && payload.data;
      let bytes;
      if (typeof data === 'string') {
        const binary = atob(data);
        bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      } else if (data) {
        bytes = new Uint8Array(data);
      } else {
        throw new Error('没有读取到字节');
      }
      return URL.createObjectURL(new Blob([bytes], { type: mime }));
    };

    const fmtSize = (bytes) => (bytes >= 1024 * 1024 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

    function ScultaWindow() {
      const [open, setOpen] = React.useState(false);
      const [mini, setMini] = React.useState(false);
      const [mode, setMode] = React.useState('viewer');
      const [pos, setPos] = React.useState(() => {
        try {
          const raw = localStorage.getItem('sculta.panel.pos');
          const parsed = raw ? JSON.parse(raw) : null;
          if (parsed && Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) return parsed;
        } catch { /* ignore */ }
        return null;
      });
      const [size, setSize] = React.useState(() => {
        try {
          const raw = localStorage.getItem('sculta.panel.size');
          const parsed = raw ? JSON.parse(raw) : null;
          if (parsed && parsed.width >= 460 && parsed.height >= 360) return parsed;
        } catch { /* ignore */ }
        return { ...WIN_DEFAULT };
      });
      const winRef = React.useRef(null);
      const [project, setProject] = React.useState('');
      const [port, setPort] = React.useState('');
      const [log, setLog] = React.useState('');
      const [files, setFiles] = React.useState([]);
      const [status, setStatus] = React.useState('就绪');
      const [busy, setBusy] = React.useState(false);
      const [input, setInput] = React.useState('');
      const [preview, setPreview] = React.useState(null);
      const [wantViewer, setWantViewer] = React.useState(() => {
        try { return localStorage.getItem('sculta.viewer.want') !== '0'; } catch { return true; }
      });

      const drag = React.useRef(null);
      const lastStamp = React.useRef(0);
      const autoServed = React.useRef(false);

      React.useEffect(() => {
        if (!pos) return;
        try { localStorage.setItem('sculta.panel.pos', JSON.stringify(pos)); } catch { /* ignore */ }
      }, [pos]);

      React.useEffect(() => {
        try { localStorage.setItem('sculta.viewer.want', wantViewer ? '1' : '0'); } catch { /* ignore */ }
      }, [wantViewer]);

      // Each time the window is closed, the next open re-evaluates the service
      // (preference + port + health) instead of blindly sending a command again.
      React.useEffect(() => {
        if (!open) autoServed.current = false;
      }, [open]);

      // Native resize handle: width/height live in state so closing and
      // re-opening (or minimising) restores the same window box.
      React.useEffect(() => {
        const node = winRef.current;
        if (!node || mini || !open) return undefined;
        let frame = 0;
        const observer = new ResizeObserver(() => {
          // Border-box, not contentRect: the window has a 1px border and
          // feeding content size back into `width` would shrink it every frame.
          const rect = node.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          const next = { width: Math.round(rect.width), height: Math.round(rect.height) };
          if (next.width < 460 || next.height < 360) return;
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(() => {
            setSize((prev) => (
              Math.abs(prev.width - next.width) < 2 && Math.abs(prev.height - next.height) < 2
                ? prev
                : next
            ));
            try { localStorage.setItem('sculta.panel.size', JSON.stringify(next)); } catch { /* ignore */ }
          });
        });
        observer.observe(node);
        return () => { cancelAnimationFrame(frame); observer.disconnect(); };
      }, [open, mini]);

      const health = async (candidate) => {
        if (!candidate) return false;
        try {
          const response = await fetch(`http://127.0.0.1:${candidate}/health`, { cache: 'no-store' });
          return response.ok;
        } catch {
          return false;
        }
      };

      // Every file is optional: a missing .active must not wipe the port we just
      // learned, otherwise the window flips back to "no service" while the
      // service is still running.
      const refresh = React.useCallback(async () => {
        const sid = sessionId();
        if (!sid) return;
        const active = (await readText(sid, 'SCULTA/.active').catch(() => '')).trim();
        setProject(active);
        setPort((await readText(sid, 'SCULTA/.viewer-port').catch(() => '')).trim());
        setLog(await readText(sid, 'SCULTA/.run.log').catch(() => ''));
        if (!active) {
          setFiles([]);
          return;
        }
        try {
          const listing = unwrap(await api.remote.workspaceFiles.list(sid, `SCULTA/${active}/out`, new AbortController().signal));
          setFiles((listing?.entries || []).filter((entry) => entry.type === 'file'));
        } catch {
          setFiles([]);
        }
      }, []);

      React.useEffect(() => {
        let stopped = false;
        const tick = async () => {
          if (stopped) return;
          const sid = sessionId();
          if (!sid) return;
          try {
            const text = await readText(sid, 'SCULTA/.open');
            const stamp = Number(text.trim());
            if (!Number.isFinite(stamp) || stamp === lastStamp.current) return;
            if (Math.abs(Date.now() - stamp) > 120_000) return;
            lastStamp.current = stamp;
            setOpen(true);
            setMini(false);
            await refresh();
            if (!autoServed.current) {
              autoServed.current = true;
              if (wantViewer) {
                const portText = (await readText(sid, 'SCULTA/.viewer-port').catch(() => '')).trim();
                if (!portText || !(await health(portText))) {
                  await exec('serve');
                  await refresh();
                }
              }
            }
          } catch { /* marker does not exist yet */ }
        };
        tick();
        const timer = window.setInterval(tick, 2000);
        return () => { stopped = true; window.clearInterval(timer); };
      }, [refresh, wantViewer]);

      const exec = async (rawCommand) => {
        const sid = sessionId();
        const cmd = String(rawCommand ?? '').trim();
        if (!sid || !cmd || busy) return;
        setBusy(true);
        setStatus('运行中…');
        try {
          const out = await api.remote.commands.execute(sid, `/scu3d ${cmd}`, []);
          const result = findCommandResult(out) || commandResult(out);
          setStatus(result?.text || '完成');
          await refresh();
        } catch (error) {
          setStatus(String((error && error.message) || error));
        } finally {
          setBusy(false);
        }
      };

      const run = async () => {
        const cmd = input.trim();
        if (!cmd) return;
        setInput('');
        await exec(cmd);
      };

      const toggleViewer = async () => {
        if (port) {
          setWantViewer(false);
          await exec('serve off');
          setPort('');
        } else {
          setWantViewer(true);
          await exec('serve');
          await refresh();
        }
      };

      const previewFile = async (entry) => {
        const sid = sessionId();
        if (!sid || !project) return;
        const rel = `SCULTA/${project}/out/${entry.name}`;
        try {
          if (/\.(png|svg)$/i.test(entry.name)) {
            const payload = unwrap(await api.remote.workspaceFiles.readBytes(sid, rel, {}, new AbortController().signal));
            setPreview({ name: entry.name, url: bytesToUrl(payload, entry.name.endsWith('.svg') ? 'image/svg+xml' : 'image/png') });
          } else {
            await navigator.clipboard?.writeText(rel);
            setStatus(`已复制路径：${rel}`);
          }
        } catch (error) {
          setStatus(`预览失败：${String((error && error.message) || error)}`);
        }
      };

      const startDrag = (event) => {
        if (event.target.closest('button')) return;
        const rect = event.currentTarget.getBoundingClientRect();
        drag.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top };
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* ignore */ }
      };
      const moveDrag = (event) => {
        if (!drag.current) return;
        setPos({
          x: Math.max(0, Math.min(window.innerWidth - 160, event.clientX - drag.current.dx)),
          y: Math.max(0, Math.min(window.innerHeight - 48, event.clientY - drag.current.dy)),
        });
      };
      const endDrag = () => { drag.current = null; };
      const stop = (event) => event.stopPropagation();

      // Centre the window and restore the default size. Useful after the
      // window was dragged under the DSH title bar or off-screen.
      const resetWindow = () => {
        const width = Math.max(460, Math.min(WIN_DEFAULT.width, window.innerWidth - 24));
        const height = Math.max(360, Math.min(WIN_DEFAULT.height, window.innerHeight - 24));
        setSize({ width, height });
        setPos({
          x: Math.max(0, Math.round((window.innerWidth - width) / 2)),
          y: Math.max(0, Math.round((window.innerHeight - height) / 2)),
        });
        try { localStorage.setItem('sculta.panel.size', JSON.stringify({ width, height })); } catch { /* ignore */ }
        setStatus('窗口已复位');
      };

      // The viewer page's left-panel "浮窗复位" button cannot reach this
      // component (cross-origin iframe), so it posts a message instead.
      React.useEffect(() => {
        if (!port) return undefined;
        const viewerOrigin = `http://127.0.0.1:${port}`;
        const onMessage = (event) => {
          if (event.origin !== viewerOrigin) return;
          if (!event.data || event.data.type !== 'sculta-window-reset') return;
          setMini(false);
          resetWindow();
        };
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
      }, [port]);

      const btn = {
        border: `1px solid ${C.border}`, background: C.panel2, color: C.text,
        borderRadius: '6px', cursor: 'pointer', padding: '4px 8px', font: '11.5px system-ui,sans-serif',
      };
      const tab = (name, label) => h('button', {
        type: 'button', onPointerDown: stop, onClick: () => setMode(name),
        style: { ...btn, padding: '3px 10px', color: mode === name ? C.brand : C.muted,
          borderColor: mode === name ? C.brand : C.border },
      }, label);

      // Minimising or closing only hides the window: the iframe stays mounted so
      // the selected model, camera and panel state survive.
      const pill = mini ? h('div', {
          onPointerDown: startDrag, onPointerMove: moveDrag, onPointerUp: endDrag, onPointerCancel: endDrag,
          style: {
            position: 'fixed', left: pos ? pos.x : Math.max(24, window.innerWidth - 220), top: pos ? pos.y : 96,
            zIndex: 61, display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 10px',
            borderRadius: '10px', background: C.panel, border: `1px solid ${C.border}`,
            boxShadow: '0 10px 24px rgba(0,0,0,.4)', cursor: 'move',
            font: '12px "Segoe UI","Microsoft YaHei",system-ui,sans-serif', color: C.muted,
          },
        },
          h('span', { style: { color: C.brand, fontWeight: 700 } }, 'Sculta 工作台'),
          h('button', { type: 'button', onPointerDown: stop, onClick: () => setMini(false), style: btn }, '展开'),
          h('button', { type: 'button', onPointerDown: stop, onClick: () => setOpen(false), style: btn }, '×'),
        ) : null;

      const consoleView = h(React.Fragment, null,
        h('pre', {
          style: { flex: 1, margin: 0, padding: '8px 10px', overflow: 'auto',
            font: '11.5px/1.55 ui-monospace,Consolas,monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: C.text },
        }, log || '在下面输入命令，例如：eval examples/flange.sculta --out out/flange.glb'),
        h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', padding: '6px 10px',
          borderTop: `1px solid ${C.border}`, background: C.panel2 } },
          h('span', { style: { color: C.brand, font: '12px ui-monospace,Consolas,monospace' } }, 'sculta>'),
          h('input', {
            value: input,
            onChange: (event) => setInput(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); void run(); } },
            disabled: busy,
            placeholder: 'eval examples/flange.sculta --out out/flange.glb',
            style: { flex: 1, background: 'transparent', border: 'none', outline: 'none', color: C.text,
              font: '12px ui-monospace,Consolas,monospace' },
          }),
          h('button', { type: 'button', onClick: () => void run(), disabled: busy, style: { ...btn, color: busy ? C.muted : C.brand } }, busy ? '运行中' : '运行'),
          h('button', { type: 'button', onClick: () => void refresh(), style: btn }, '刷新'),
        ),
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px', padding: '6px 10px',
          borderTop: `1px solid ${C.border}`, maxHeight: '70px', overflow: 'auto' } },
          files.length
            ? files.map((entry) => h('button', {
              key: entry.name, type: 'button', onClick: () => void previewFile(entry),
              style: { ...btn, padding: '2px 7px', fontSize: '10.5px', color: C.muted,
                maxWidth: '190px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            }, `${entry.name} · ${fmtSize(Number(entry.size ?? entry.bytes ?? 0))}`))
            : h('span', { style: { color: C.muted, fontSize: '11px' } }, '产物会出现在这里（.png/.svg 预览，其它复制路径）'),
        ),
        preview
          ? h('div', { style: { borderTop: `1px solid ${C.border}`, padding: '6px 10px', maxHeight: '200px', overflow: 'auto' } },
            h('div', { style: { color: C.muted, marginBottom: '4px' } }, preview.name),
            h('img', { src: preview.url, alt: preview.name, style: { maxWidth: '100%', display: 'block', borderRadius: '6px' } }))
          : null,
      );

      const viewerUrl = port ? `http://127.0.0.1:${port}/viewer/` : '';
      // Both tabs stay mounted: switching tabs or minimising must not reload the
      // viewer page (it would drop the selected model and the camera).
      const viewerPane = h('div', {
        style: { flex: 1, minHeight: 0, width: '100%', display: mode === 'viewer' ? 'flex' : 'none' },
      }, viewerUrl
        ? h('iframe', {
          key: viewerUrl,
          title: 'Sculta Viewer',
          src: viewerUrl,
          allow: 'fullscreen',
          style: { flex: 1, border: 'none', background: '#0b1017', width: '100%' },
        })
        : h('div', { style: { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
          color: C.muted, padding: '24px', textAlign: 'center', lineHeight: 1.7 } },
        h('div', null,
          h('div', null, '本地预览服务还没起来。'),
          h('div', null, '在对话里输入 /scu3d 或 /scu3d eval … 触发一次，就会启动服务并回填端口。'),
          h('div', { style: { marginTop: '10px' } },
            h('button', { type: 'button', onClick: () => setMode('console'), style: btn }, '切到命令模式')))));

      const consolePane = h('div', {
        style: { flex: 1, minHeight: 0, width: '100%', display: mode === 'console' ? 'flex' : 'none',
          flexDirection: 'column' },
      }, consoleView);

      const windowNode = h('div', {
        ref: winRef,
        key: 'sculta-window',
        style: {
          position: 'fixed', left: pos ? pos.x : Math.max(24, window.innerWidth - 900), top: pos ? pos.y : 70,
          zIndex: 61, boxSizing: 'border-box',
          width: `${Math.min(size.width, window.innerWidth - 24)}px`,
          height: `${Math.min(size.height, window.innerHeight - 24)}px`,
          minWidth: '460px', minHeight: '360px',
          display: open && !mini ? 'flex' : 'none',
          resize: 'both', overflow: 'hidden', flexDirection: 'column',
          background: C.panel, border: `1px solid ${C.border}`, borderRadius: '10px',
          boxShadow: '0 18px 40px rgba(0,0,0,.45)', color: C.text,
          font: '12px "Segoe UI","Microsoft YaHei",system-ui,sans-serif',
        },
      },
        h('style', { key: 'rainbow' },
          '@keyframes sculta-rainbow{0%{background-position:300% 50%}100%{background-position:0% 50%}}'),
        h('div', {
          onPointerDown: startDrag, onPointerMove: moveDrag, onPointerUp: endDrag, onPointerCancel: endDrag,
          style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 10px',
            borderBottom: `1px solid ${C.border}`, cursor: 'move', userSelect: 'none' },
        },
          h('span', { style: { color: C.brand, fontWeight: 700 } }, 'Sculta 工作台'),
          h('span', { style: { color: C.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '220px' } },
            project ? `SCULTA/${project}` : '还没有工程'),
          tab('viewer', '3D 工作台'),
          tab('console', '命令'),
          h('span', { style: { flex: 1 } }),
          h('button', {
            type: 'button', onPointerDown: stop, onClick: () => void toggleViewer(),
            style: port ? btn : {
              ...btn, color: '#fff', fontWeight: 600, borderColor: 'transparent',
              backgroundImage: 'linear-gradient(90deg,#ff5f6d 0%, #ff7a5c 12%, #ffb35e 30%, #47cf73 50%, #4da3ff 68%, #a86bff 84%, #ff5f6d 100%)',
              backgroundSize: '300% 100%',
              animation: 'sculta-rainbow 1.4s linear infinite',
              boxShadow: '0 0 10px rgba(77,163,255,.45)',
            },
          }, port ? '关闭3D预览' : '加载3D预览'),
          h('button', { type: 'button', onPointerDown: stop, onClick: () => void refresh(), style: btn, title: '刷新' }, '刷新'),
          h('button', { type: 'button', onPointerDown: stop, onClick: () => setMini(true), style: btn, title: '最小化' }, '—'),
          h('button', { type: 'button', onPointerDown: stop, onClick: () => setOpen(false), style: btn, title: '关闭窗口（预览服务继续运行）' }, '×'),
        ),
        viewerPane,
        consolePane,
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 10px',
          borderTop: `1px solid ${C.border}`, color: C.muted, fontSize: '11px' } },
          h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, status),
          h('button', {
            type: 'button', onPointerDown: stop, onClick: resetWindow,
            title: '复位：窗口回到屏幕正中并恢复默认大小',
            style: { ...btn, padding: '2px 8px', fontSize: '11px', flex: '0 0 auto' },
          }, '复位')),
      );

      return h(React.Fragment, null, windowNode, open ? pill : null);
    }

    return {
      inject: ['slots', 'sidebarRight', 'remote', 'remote.workspaceFiles', 'remote.commands'],
      apply(ctx) {
        api = ctx;
        ctx.effect(() => ctx.slots.register({
          name: 'shell.overlay',
          id: 'sculta-workbench',
          order: 41,
        }, ScultaWindow));
      },
    };
  },
});
