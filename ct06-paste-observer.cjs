'use strict';

// O Angular intercepta colagens ricas na Window do iframe e interrompe a
// propagação. Observar no Document ou após o PostRender já é tarde.
async function prepare(page) {
  await page.waitForFunction(() => !!window.tinymce?.EditorManager, null, {timeout: 10000});
  return page.evaluateHandle(() => {
    const manager = window.tinymce.EditorManager;
    const selector = 'modal-modelo-documento-sjd app-template-editor';
    let editor, frame, armed = false, observation = null;

    function current() {
      const iframe = document.querySelector(selector + ' iframe[title="Área de texto rico"]');
      return !!frame && editor === manager.activeEditor && editor.initialized && !editor.removed
        && iframe?.contentWindow === frame && editor.getDoc() === iframe.contentDocument
        && editor.getBody().isContentEditable;
    }
    function capture(event) {
      if (!armed || !event.isTrusted || !current()) return;
      armed = false;
      const data = event.clipboardData;
      const errors = [];
      function read(type) {
        try { return data?.getData(type) || ''; }
        catch { errors.push(type); return ''; }
      }
      // DataTransfer só permite a leitura durante o próprio evento.
      observation = {
        at: new Date().toISOString(), trusted: true, types: Array.from(data?.types || []),
        html: read('text/html'), rtf: read('text/rtf'), plain: read('text/plain'), errors,
        files: Array.from(data?.files || [], file => ({name: file.name, type: file.type, size: file.size}))
      };
    }
    function install() {
      frame = editor.getWin();
      frame.addEventListener('paste', capture, {capture: true, passive: true});
    }
    function added(event) {
      if (!event.editor.getElement()?.closest(selector)) return;
      manager.off('AddEditor', added);
      editor = event.editor;
      // O wrapper once() do TinyMCE 6 não encaminha o terceiro argumento.
      editor.on('PostRender', install, true);
    }
    manager.on('AddEditor', added);
    return {
      current,
      arm() {
        armed = current();
        observation = null;
        return armed;
      },
      take() {
        armed = false;
        const event = observation;
        observation = null;
        return event;
      },
      cleanup() {
        armed = false;
        observation = null;
        manager.off('AddEditor', added);
        editor?.off('PostRender', install);
        frame?.removeEventListener('paste', capture, true);
      }
    };
  });
}

async function release(handle) {
  try { await handle.evaluate(observer => observer.cleanup()); }
  finally { await handle.dispose(); }
}

module.exports = {prepare, release};
