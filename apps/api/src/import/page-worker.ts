import { parentPort, workerData } from "node:worker_threads";
import { readPage } from "./page-read.ts";

/** The thread of ./page-apart.ts: reads one page and ends. */
export interface PageInput {
  body: string;
  contentType: string | null;
  url: string;
}

const page = workerData as PageInput;
parentPort!.postMessage(readPage(page.body, page.contentType, new URL(page.url), true));
