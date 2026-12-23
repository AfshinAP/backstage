import { StreamLanguage } from '@codemirror/language';
import { json } from '@codemirror/legacy-modes/mode/javascript';
import { EditorView } from '@codemirror/view';
import { useTheme } from '@material-ui/core/styles';
import CodeMirror from '@uiw/react-codemirror';

const extensions = [
  StreamLanguage.define(json),
  EditorView.lineWrapping,
  EditorView.contentAttributes.of({ 'aria-label': 'JSON' }),
];

export const CodeEditor = (props: {
  value: string;
  onChange?: (value: string) => void;
  isReadOnly: boolean;
}) => (
  <CodeMirror
    value={props.value}
    onChange={props.onChange}
    readOnly={props.isReadOnly}
    extensions={extensions}
    theme={useTheme().palette.type}
    minHeight="200px"
    maxHeight="65vh"
  />
);
