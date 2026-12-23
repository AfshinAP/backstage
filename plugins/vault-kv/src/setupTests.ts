import '@testing-library/jest-dom';

// CodeMirror measures text, which jsdom does not support.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
