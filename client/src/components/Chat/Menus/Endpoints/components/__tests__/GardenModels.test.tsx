import { useState } from 'react';
import { QueryKeys } from 'librechat-data-provider';
import userEvent from '@testing-library/user-event';
import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CustomMenu } from '../../CustomMenu';
import GardenModels from '../GardenModels';

const mockSelectModel = jest.fn();
const mockSelectSpec = jest.fn();
const mockSave = jest.fn();
const mockMirror = {
  value: 'Codex Mirror',
  label: 'Codex Mirror',
  hasModels: true,
  icon: null,
  models: [{ name: 'gpt-6.2-sol' }, { name: 'gpt-6.3-astra' }, { name: 'codex-auto-review' }],
};
const mockSol = {
  name: 'sol',
  label: 'GPT-6.2 Sol',
  preset: { endpoint: 'Codex Mirror', model: 'gpt-6.2-sol' },
};
const mockOlderAstra = {
  name: 'astra',
  label: 'GPT-6.2 Astra',
  preset: { endpoint: 'Codex Mirror', model: 'gpt-6.2-astra' },
};
let mockSearch = '';
jest.mock('../../ModelSelectorContext', () => ({
  useModelSelectorContext: () => ({
    mappedEndpoints: [mockMirror],
    modelSpecs: [mockSol, mockOlderAstra],
    selectedValues: { endpoint: mockMirror.value, model: 'gpt-6.2-sol', modelSpec: 'sol' },
    endpointsConfig: {},
    searchValue: mockSearch,
    searchResults: mockSearch ? [] : null,
    handleSelectSpec: mockSelectSpec,
    handleSelectModel: mockSelectModel,
  }),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useFavorites: () => ({
    favorites: [
      { endpoint: 'Codex Mirror', model: 'gpt-6.2-sol' },
      { spec: 'sol' },
      { agentId: 'saved' },
    ],
    reorderFavorites: mockSave,
  }),
}));

function Picker() {
  const [search, setSearch] = useState('');
  mockSearch = search;
  return (
    <CustomMenu
      trigger={<button>{'Models'}</button>}
      combobox={<input placeholder=" " />}
      comboboxLabel="Find"
      onSearch={setSearch}
    >
      <GardenModels />
    </CustomMenu>
  );
}

function mount() {
  const client = new QueryClient();
  client.setQueryData([QueryKeys.modelFirstSeen, mockMirror.value], {
    'gpt-6.2-sol': 1,
    'gpt-6.2-astra': 1,
    'gpt-6.3-astra': 1,
  });
  render(
    <QueryClientProvider client={client}>
      <Picker />
    </QueryClientProvider>,
  );
}

beforeEach(() => jest.clearAllMocks());

it('shows newly discovered chat models one click away, keeps the active preset and uses the original selection paths', async () => {
  mount();
  await userEvent.click(screen.getByText('Models'));
  const options = await screen.findAllByRole('option');
  expect(options).toHaveLength(3);
  expect(options[0]).toHaveTextContent('gpt-6.3-astra');
  expect(options[1]).toHaveTextContent('GPT-6.2 Sol');
  expect(options[1]).toHaveAttribute('aria-selected', 'true');
  expect(options[2]).toHaveTextContent('GPT-6.2 Astra');
  await userEvent.click(within(options[1]).getByRole('button', { name: 'com_ui_unpin' }));
  expect(mockSave).toHaveBeenCalledWith([{ agentId: 'saved' }], true);
  expect(mockSelectSpec).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText('gpt-6.3-astra'));
  expect(mockSelectModel).toHaveBeenCalledWith(mockMirror, 'gpt-6.3-astra');
});

it('searches the same rows and selects a merged preset by keyboard', async () => {
  mount();
  await userEvent.click(screen.getByText('Models'));
  const input = await screen.findByRole('combobox');
  await userEvent.type(input, 'review');
  expect(await screen.findByText('com_ui_no_results_found')).toBeInTheDocument();
  await userEvent.clear(input);
  await userEvent.type(input, 'gpt-6.2 sol');
  expect(await screen.findAllByRole('option')).toHaveLength(1);
  await userEvent.keyboard('{ArrowDown}{Enter}');
  expect(mockSelectSpec).toHaveBeenCalledWith(mockSol);
});
