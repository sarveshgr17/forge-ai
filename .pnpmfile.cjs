// @prisma/client names Prisma's CLI and TypeScript as optional peers. Because apps/api has both
// for development, pnpm would also install them where only the client is needed: in its image.
module.exports = {
  hooks: {
    readPackage(pkg) {
      if (pkg.name === "@prisma/client") {
        delete pkg.peerDependencies;
        delete pkg.peerDependenciesMeta;
      }
      return pkg;
    },
  },
};
