import { mayShareUnfinishedHtmlTag } from "@t3tools/shared/markdownNativeAutolinks";
import { createMarkdownBlockFold } from "@t3tools/shared/markdownStreamBlocks";
import {
  hasProseFileLinks,
  markdownForNativeParsing,
  markdownForNativeRendering,
  markdownHasHtml,
  markdownWithFileEmbeds,
  markdownWithProseFileLinks,
  markdownWithTableBreaks,
  markdownWithTextDirection,
} from "./markdownDocument";

export interface NativeMarkdownOptions {
  readonly drivePaths: boolean | undefined;
  readonly math: boolean;
  readonly fileEmbedLabel?: ((href: string, standalone: boolean) => string | null) | undefined;
}

export interface NativeMarkdown {
  readonly markdown: string;
  readonly fileHrefs: ReadonlySet<string>;
}

const NO_FILE_HREFS: ReadonlySet<string> = new Set();

/**
 * The Markdown the native renderer draws, from one pass over all of `markdown`. A block of a
 * longer document passes that document's file link checks.
 */
export function wholeNativeMarkdown(
  markdown: string,
  { drivePaths, math, fileEmbedLabel }: NativeMarkdownOptions,
  documentHasProse = false,
): NativeMarkdown {
  if (drivePaths === undefined || !fileEmbedLabel) {
    const rendered = markdownForNativeRendering(markdown, drivePaths, documentHasProse);
    return { markdown: markdownWithTextDirection(rendered, math), fileHrefs: NO_FILE_HREFS };
  }
  const content = markdownWithProseFileLinks(
    markdownForNativeParsing(markdown),
    drivePaths,
    documentHasProse,
  );
  const files = markdownWithFileEmbeds(content, fileEmbedLabel);
  return {
    markdown: markdownWithTextDirection(markdownWithTableBreaks(files.markdown), math),
    fileHrefs: files.fileHrefs,
  };
}

function joined(parts: ReadonlyArray<NativeMarkdown>): NativeMarkdown {
  const linked = parts.filter((part) => part.fileHrefs.size > 0);
  return {
    markdown: parts.map((part) => part.markdown).join(""),
    fileHrefs:
      linked.length > 1
        ? new Set(linked.flatMap((part) => [...part.fileHrefs]))
        : (linked[0]?.fileHrefs ?? NO_FILE_HREFS),
  };
}

function streamedNativeMarkdown(options: NativeMarkdownOptions) {
  const { drivePaths } = options;
  if (drivePaths === undefined) return (markdown: string) => wholeNativeMarkdown(markdown, options);
  const hasProse = (source: string) =>
    hasProseFileLinks(markdownForNativeParsing(source), drivePaths);
  const fold = createMarkdownBlockFold(
    // Raw HTML can turn into Markdown that reaches other blocks, like a `<p>` before a definition.
    (source) => {
      if (markdownHasHtml(source)) return null;
      const prose = hasProse(source);
      const normal = wholeNativeMarkdown(source, options, prose);
      let withProse: NativeMarkdown | undefined;
      return {
        source,
        prose,
        prepared: (documentHasProse: boolean) =>
          prose || !documentHasProse
            ? normal
            : (withProse ??= wholeNativeMarkdown(source, options, true)),
      };
    },
    (blocks) => {
      // A block that ends inside an HTML tag, which a later block's URL may be an attribute of.
      let opensTag = false;
      for (const { source } of blocks) {
        if (opensTag && mayShareUnfinishedHtmlTag.later(source)) return null;
        opensTag ||= mayShareUnfinishedHtmlTag.earlier(source);
      }
      let normal: NativeMarkdown | undefined;
      let withProse: NativeMarkdown | undefined;
      return {
        opensTag,
        prose: blocks.some((block) => block.prose),
        prepared: (documentHasProse: boolean) =>
          documentHasProse
            ? (withProse ??= joined(blocks.map((block) => block.prepared(true))))
            : (normal ??= joined(blocks.map((block) => block.prepared(false)))),
      };
    },
  );
  return (markdown: string): NativeMarkdown => {
    const blocks = fold(markdown);
    if (
      blocks === null ||
      (blocks.finished.opensTag && mayShareUnfinishedHtmlTag.later(blocks.tail)) ||
      markdownHasHtml(blocks.tail)
    ) {
      return wholeNativeMarkdown(markdown, options);
    }
    const { finished, tail } = blocks;
    const documentHasProse = finished.prose || hasProse(tail);
    return joined([
      finished.prepared(documentHasProse),
      wholeNativeMarkdown(tail, options, documentHasProse),
    ]);
  };
}

// Threads open side by side each have their own embed labels.
const MAX_OPTION_SETS = 8;
const preparers: Array<{
  readonly options: NativeMarkdownOptions;
  readonly prepare: (markdown: string) => NativeMarkdown;
}> = [];

/**
 * `wholeNativeMarkdown`, with the blocks a reply has finished prepared once: while it streams,
 * each update prepares only the block still being written.
 */
export function nativeMarkdown(markdown: string, options: NativeMarkdownOptions): NativeMarkdown {
  let preparer = preparers.find(
    (known) =>
      known.options.drivePaths === options.drivePaths &&
      known.options.math === options.math &&
      known.options.fileEmbedLabel === options.fileEmbedLabel,
  );
  if (preparer === undefined) {
    if (preparers.length >= MAX_OPTION_SETS) preparers.shift();
    preparer = { options, prepare: streamedNativeMarkdown(options) };
    preparers.push(preparer);
  }
  return preparer.prepare(markdown);
}
