const { resolve } = require('path');
const glob = require('glob');
const path = require('path');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const { ESBuildMinifyPlugin } = require('esbuild-loader');
const { ProvidePlugin, BannerPlugin } = require('webpack');
const CopyPlugin = require('copy-webpack-plugin');

// Baseado no modelo oficial: https://github.com/remnoteio/remnote-plugin-template-react
const isProd = process.env.NODE_ENV === 'production';
const SANDBOX_SUFFIX = '-sandbox';

const config = {
  mode: isProd ? 'production' : 'development',
  entry: glob.sync('./src/widgets/**/*.tsx').reduce((obj, el) => {
    const rel = path.relative('src/widgets', el).replace(/\.[tj]sx?$/, '').replace(/\\/g, '/');
    obj[rel] = el;
    obj[`${rel}${SANDBOX_SUFFIX}`] = el;
    return obj;
  }, {}),
  output: { path: resolve(__dirname, 'dist'), filename: '[name].js', publicPath: '' },
  resolve: { extensions: ['.js', '.jsx', '.ts', '.tsx'] },
  module: {
    rules: [{ test: /\.(ts|tsx|jsx|js)?$/, loader: 'esbuild-loader', options: { loader: 'tsx', target: 'es2020' } }],
  },
  plugins: [
    new HtmlWebpackPlugin({
      templateContent: `
      <body></body>
      <script type="text/javascript">
      const urlSearchParams = new URLSearchParams(window.location.search);
      const queryParams = Object.fromEntries(urlSearchParams.entries());
      const widgetName = queryParams["widgetName"];
      if (widgetName == undefined) {document.body.innerHTML+="Widget ID not specified."}
      const s = document.createElement('script');
      s.type = "module";
      s.src = widgetName+"${SANDBOX_SUFFIX}.js";
      document.body.appendChild(s);
      </script>
    `,
      filename: 'index.html',
      inject: false,
    }),
    new ProvidePlugin({ React: 'react', reactDOM: 'react-dom' }),
    new BannerPlugin({
      banner: (file) => (!file.chunk.name.includes(SANDBOX_SUFFIX) ? 'const IMPORT_META=import.meta;' : ''),
      raw: true,
    }),
    new CopyPlugin({ patterns: [{ from: 'public', to: '' }, { from: 'README.md', to: '' }] }),
  ],
};

if (isProd) {
  config.optimization = { minimize: true, minimizer: [new ESBuildMinifyPlugin()] };
} else {
  config.devServer = {
    port: 8080,
    hot: true,
    compress: true,
    headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'baggage, sentry-trace' },
  };
}

module.exports = config;
