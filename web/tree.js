export function descendants(folders, id) {
  const result = new Set([id]);
  const children = new Map();
  for (const folder of folders) {
    if (!children.has(folder.parentId)) children.set(folder.parentId, []);
    children.get(folder.parentId).push(folder.id);
  }
  const queue = [id];
  for (let i = 0; i < queue.length; i++) {
    for (const child of children.get(queue[i]) ?? []) {
      if (!result.has(child)) { result.add(child); queue.push(child); }
    }
  }
  return result;
}

export function folderPath(folders, id) {
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const path = [];
  const visited = new Set();
  while (id != null && !visited.has(id)) {
    visited.add(id);
    const folder = byId.get(id);
    if (!folder) break;
    path.unshift(folder);
    id = folder.parentId;
  }
  return path;
}
