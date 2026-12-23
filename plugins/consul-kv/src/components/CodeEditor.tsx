import { StreamLanguage } from '@codemirror/language';
import { yaml } from '@codemirror/legacy-modes/mode/yaml';
import { EditorView } from '@codemirror/view';
import { useTheme } from '@material-ui/core/styles';
import CodeMirror from '@uiw/react-codemirror';

// Consul's UI highlights every value as YAML, which also suits JSON.
const extensions = [
  StreamLanguage.define(yaml),
  EditorView.lineWrapping,
  EditorView.contentAttributes.of({ 'aria-label': 'Value' }),
];

/** CodeMirror, the editor that Consul's own UI uses. */
export const CodeEditor = (props: {
  value: string;
  onChange: (value: string) => void;
  isReadOnly: boolean;
}) => (
  <CodeMirror
    value={props.value}
    onChange={props.onChange}
    readOnly={props.isReadOnly}
    extensions={extensions}
    theme={useTheme().palette.type}
    minHeight="320px"
    maxHeight="65vh"
  />
);
