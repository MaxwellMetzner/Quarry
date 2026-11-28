export const jobKey = id => "job:" + id;
export const lockKey = id => "VidEO transfer " + id;

export async function stage(id, create = false) {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(id, { create });
}

export async function clearStage(id) {
  const root = await navigator.storage.getDirectory();
  try { await root.removeEntry(id, { recursive: true }); }
  catch (error) { if (error.name !== "NotFoundError") throw error; }
}

export async function storePlan(id, plan) {
  const dir = await stage(id, true);
  const file = await dir.getFileHandle("playlist.json", { create: true });
  const out = await file.createWritable();
  await out.write(JSON.stringify(plan));
  await out.close();
}

export async function loadPlan(id) {
  const dir = await stage(id);
  const file = await dir.getFileHandle("playlist.json");
  return JSON.parse(await (await file.getFile()).text());
}

export async function saveAssembled(id, plan, destination) {
  const dir = await stage(id);
  const output = await destination.createWritable();
  try {
    for (let i = 0; i < plan.parts.length; i++) {
      const handle = await dir.getFileHandle(String(i));
      await (await handle.getFile()).stream().pipeTo(output, { preventClose: true, preventAbort: true });
    }
    await output.close();
  } catch (error) {
    await output.abort().catch(() => {});
    throw error;
  }
}
