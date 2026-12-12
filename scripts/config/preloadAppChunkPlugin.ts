import type { HtmlTagDescriptor, Plugin } from 'vite';

// Discover App's static imports from this build. Keep route chunks lazy.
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

      if (tags.length === 0) return html;

      return {
        html,
        tags,
      };
    },
  },
});
