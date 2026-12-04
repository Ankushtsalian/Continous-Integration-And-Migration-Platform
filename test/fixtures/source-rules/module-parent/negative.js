if (require.main === module) start();
node.module.parent;
function visit(module) {
  return module.parent;
}
