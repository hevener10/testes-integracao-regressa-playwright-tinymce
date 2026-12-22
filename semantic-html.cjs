'use strict';

function compareSemanticHtml(page, expected, actual) {
  return compareHtml(page, expected, actual, false);
}

function comparePreviewHtml(page, editorHtml, requestHtml) {
  return compareHtml(page, editorHtml, requestHtml, true);
}

async function compareHtml(page, expected, actual, preview) {
  return page.evaluate(({expected, actual, preview}) => {
    function parse(html) {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const root = doc.body;
      root.querySelectorAll('span').forEach(span => {
        if (!span.attributes.length && span.childNodes.length === 1 && span.firstChild.nodeName === 'BR') {
          span.replaceWith(span.firstChild);
        }
      });
      root.normalize();
      return root;
    }
    // A prévia reagrupa datas com a pontuação e protege termos que poderiam
    // quebrar no PDF. Projetar só essas mudanças na cópia do editor mantém a
    // comparação da requisição estrita, inclusive nos fragmentos formatados.
    function projectPreview(root) {
      const doc = root.ownerDocument;
      for (const span of root.querySelectorAll('span[style]')) {
        if (span.style.whiteSpace !== 'nowrap' || span.closest('table,a,pre,code,[contenteditable="false"]')) continue;
        const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(span.textContent);
        if (!date) continue;
        const [, day, month, year] = date.map(Number);
        const value = new Date(0);
        value.setUTCFullYear(year, month - 1, day);
        if (!year || value.getUTCFullYear() !== year || value.getUTCMonth() !== month - 1 || value.getUTCDate() !== day) continue;
        span.style.removeProperty('white-space');
        span.style.removeProperty('overflow-wrap');
        if (!span.style.length && span.attributes.length === 1) span.replaceWith(...span.childNodes);
      }
      root.normalize();
      const ranges = [];
      let token;
      function finish() {
        if (!token) return;
        const {text, first, start, last, end} = token;
        token = undefined;
        if (text.length > 48 || (first === last && !text.includes('/')) || /^www\./i.test(text)) return;
        if (!/^[(“"]?[\p{L}\d.-]+(?:\/[\p{L}\d.-]+)*[)”".,;:]*$/u.test(text)) return;
        const range = doc.createRange();
        range.setStart(first, start);
        range.setEnd(last, end);
        ranges.push(range);
      }
      function visit(node) {
        if (node.nodeType === Node.TEXT_NODE) {
          for (const part of node.data.matchAll(/\S+|\s+/g)) {
            if (/^\s/.test(part[0])) { finish(); continue; }
            if (!token) token = {text: '', first: node, start: part.index};
            token.text += part[0];
            token.last = node;
            token.end = part.index + part[0].length;
          }
          return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE || node.matches('[data-mce-type="bookmark"]')) return;
        if (node.matches('table,a,script,style,noscript,pre,code,kbd,samp,tt,br,img,hr,[contenteditable="false"]')) {
          finish();
          return;
        }
        const block = node.matches('p,div,li,td,th,caption,h1,h2,h3,h4,h5,h6,blockquote,tr,thead,tbody,tfoot');
        if (block) finish();
        node.childNodes.forEach(visit);
        if (block) finish();
      }
      visit(root);
      finish();
      for (const range of ranges.reverse()) {
        const span = doc.createElement('span');
        span.style.cssText = 'white-space:nowrap;overflow-wrap:normal;text-indent:0';
        span.append(range.extractContents());
        range.insertNode(span);
      }
      root.normalize();
    }
    const differences = [];
    const report = (path, field) => {
      if (differences.length < 10) differences.push({path, field});
    };
    function compareStyle(a, b, path) {
      const keys = new Set([...a.style, ...b.style]);
      for (const key of keys) {
        const left = a.style.getPropertyValue(key), right = b.style.getPropertyValue(key);
        const closeWidth = key === 'width' && /^\d+(?:\.\d+)?px$/.test(left) &&
          /^\d+(?:\.\d+)?px$/.test(right) && Math.abs(parseFloat(left) - parseFloat(right)) <= 0.001001;
        if ((!closeWidth && left !== right) || a.style.getPropertyPriority(key) !== b.style.getPropertyPriority(key)) {
          report(path, 'style.' + key);
        }
      }
    }
    function compare(a, b, path) {
      if (differences.length >= 10) return;
      if (!a || !b || a.nodeName !== b.nodeName) return report(path, 'node');
      if (a.nodeType !== Node.ELEMENT_NODE) {
        if (a.nodeValue !== b.nodeValue) report(path, 'content');
        return;
      }
      for (const key of new Set([...a.getAttributeNames(), ...b.getAttributeNames()])) {
        if (key === 'style') compareStyle(a, b, path);
        else if (key !== 'xmlns' && a.getAttribute(key) !== b.getAttribute(key)) report(path, key);
      }
      if (a.childNodes.length !== b.childNodes.length) report(path, 'childCount');
      for (let i = 0; i < a.childNodes.length && differences.length < 10; i++) {
        compare(a.childNodes[i], b.childNodes[i], path + '/' + a.childNodes[i].nodeName + '[' + i + ']');
      }
    }
    const reference = parse(expected);
    if (preview) projectPreview(reference);
    compare(reference, parse(actual), 'body');
    return {equal: differences.length === 0, differences};
  }, {expected, actual, preview});
}

module.exports = {compareSemanticHtml, comparePreviewHtml};
