'use strict';

async function compareSemanticHtml(page, expected, actual) {
  return page.evaluate(({expected, actual}) => {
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
    compare(parse(expected), parse(actual), 'body');
    return {equal: differences.length === 0, differences};
  }, {expected, actual});
}

module.exports = {compareSemanticHtml};
