const webpack = require('webpack');

// 最佳实践配置示例
module.exports = {
  experimental: {
    serverComponentsExternalPackages: [
      '@opendocsg/pdf2md', 
      'pdfjs-dist', 
      '@hyzyla/pdfium', 
      'electron',
      '@dweb-browser/zstd-wasm',  // Externalize to prevent WASM bundling issues
      // sharp loads a platform-specific .node binding plus libvips DLLs.
      // Bundled, webpack decides how that binding gets reached; external, it
      // is a plain require() from node_modules at runtime - which is what the
      // asarUnpack rules are written for (node_modules/sharp and
      // node_modules/@img are both unpacked, so the binary is on disk).
      'sharp',
      // pdf2md-js carries its own older sharp (0.33.5) nested under itself.
      // Bundled, webpack inlines that copy and cannot resolve its
      // `require('@img/sharp-win32-x64')` - the name is computed at runtime -
      // so sharp's loader threw "Could not load the sharp module using the
      // win32-x64 runtime" even though the binding sits on disk and loads
      // fine. That threw out of getFilePageCount at the top of the file
      // processing task, which is why a PDF upload "finished" having produced
      // no markdown and no chunks. External, Node resolves the nested copy
      // itself and gets the right binary.
      'pdf2md-js'
    ],
    esmExternals: 'loose'
  },
  webpack: (config, { isServer }) => {
    // Externalize electron for both server and client builds
    // Electron is only available at runtime in Electron environment, not during Next.js build
    config.externals = config.externals || [];
    config.externals.push('electron');
    
    // Ignore electron modules and WASM files completely - they're not available during Next.js build
    // This prevents webpack from trying to parse and bundle Electron code and WASM modules
    config.plugins = config.plugins || [];
    config.plugins.push(
      new webpack.IgnorePlugin({
        resourceRegExp: /^\.\.\/.*electron/,
        contextRegExp: /lib\/utils/
      }),
      new webpack.IgnorePlugin({
        resourceRegExp: /@dweb-browser\/zstd-wasm/
      }),
      new webpack.IgnorePlugin({
        resourceRegExp: /\.wasm$/
      })
    );
    
    // Externalize electron modules and WASM dependencies to prevent webpack from bundling them
    // These are only available at runtime in Electron context
    config.externals.push(function ({ request }, callback) {
      if (!request) {
        return callback();
      }
      
      // Externalize any imports from electron/ directory (relative paths)
      if (
        request.includes('electron/modules/') ||
        request.includes('electron\\modules\\') ||
        /\.\.\/.*electron/.test(request) ||
        /\.\/.*electron/.test(request) ||
        request.startsWith('../../electron/') ||
        request.startsWith('../electron/') ||
        request.startsWith('./electron/')
      ) {
        return callback(null, `commonjs ${request}`);
      }
      
      // Externalize @dweb-browser/zstd-wasm and WASM files (used by electron modules)
      if (
        request.includes('@dweb-browser/zstd-wasm') ||
        request.includes('zstd-wasm') ||
        request.endsWith('.wasm')
      ) {
        return callback(null, `commonjs ${request}`);
      }
      
      callback();
    });
    
    if (!isServer) {
      config.externals.push({
        unpdf: 'window.unpdf',
        'pdfjs-dist': 'window.pdfjsLib'
      });
    } else {
      config.externals.push('pdfjs-dist');
      config.externals.push('@hyzyla/pdfium');
    }
    return config;
  }
};
