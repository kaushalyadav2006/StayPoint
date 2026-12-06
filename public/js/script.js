// Example starter JavaScript for disabling form submissions if there are invalid fields
(() => {
  'use strict'

  // Fetch all the forms we want to apply custom Bootstrap validation styles to
  const forms = document.querySelectorAll('.needs-validation')

  // Loop over them and prevent submission
  Array.from(forms).forEach(form => {
    form.addEventListener('submit', event => {
      if (!form.checkValidity()) {
        event.preventDefault()
        event.stopPropagation()
      }

      form.classList.add('was-validated')
    }, false)
  })

  const searchForm = document.querySelector('.search-box')
  const searchInput = searchForm?.querySelector('.search-inp')
  const searchClearBtn = searchForm?.querySelector('.search-clear')

  if (searchInput && searchClearBtn) {
    const syncSearchClear = () => {
      searchClearBtn.hidden = !searchInput.value.trim().length
    }
    syncSearchClear()
    searchInput.addEventListener('input', syncSearchClear)
    searchClearBtn.addEventListener('click', () => {
      searchInput.value = ''
      syncSearchClear()
      searchInput.focus()
    })
  }
})()