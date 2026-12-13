import type { HtmlTagDescriptor, Plugin } from 'vite';

// Only hint small static dependencies. A direct census URL can still lead to login.
const CENSUS_HINT_BUDGET = 160 * 1024;
export const preloadAppChunkPlugin = (): Plugin => ({
  name: 'preload-app-chunk',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler(html, ctx) {
      const bundle = ctx.bundle;
      if (!bundle) return html;

      const tags: HtmlTagDescriptor[] = [];
      const add = (file: string, rel: string) => {
        const href = `/${file.replace(/^\/+/, '')}`;
        if (html.includes(`href="${href}"`)) return;
        tags.push({ tag: 'link', attrs: { rel, crossorigin: true, href }, injectTo: 'head' });
      };
      const app = Object.values(bundle).find(item => item.type === 'chunk' && item.name === 'App');
      if (app?.type !== 'chunk') return html;
      add(app.fileName, 'modulepreload');
      for (const file of app.imports) {
        if (file.endsWith('.js')) add(file, 'modulepreload');
      }
      app.viteMetadata?.importedCss.forEach(file => add(file, 'stylesheet'));

      const census = Object.values(bundle).find(
        item => item.type === 'chunk' && item.name === 'CensusRouteView'
      );
      if (census?.type === 'chunk') {
        const files = [census.fileName, ...census.imports]
          .filter(
            file =>
              !html.includes(`href="/${file}"`) && !tags.some(tag => tag.attrs?.href === `/${file}`)
          )
          .map(file => bundle[file])
          .filter(item => item?.type === 'chunk')
          .sort((a, b) => a.code.length - b.code.length);
        let remaining = CENSUS_HINT_BUDGET;
        const hints: string[] = [];
        for (const file of files) {
          remaining -= Buffer.byteLength(file.code);
          if (remaining < 0) break;
          hints.push(`/${file.fileName}`);
        }
        if (hints.length) {
          html = html.replace(
            'src="/startup-surface.js"',
            `src="/startup-surface.js" data-census-preload="${hints.join(' ')}"`
          );
        }
      }

      if (tags.length === 0) return html;

      return {
        html,
        tags,
      };
    },
  },
});
