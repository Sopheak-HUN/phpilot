<?php
namespace App\Models;

use App\Contracts\HasName;

/**
 * A registered user.
 */
class Users extends Base implements HasName
{
    private string $name;

    /**
     * 
     *
     * @param string $name
     * @param Address|null $address
     */
    

    public function __construct(string $name, private ?Address $address = null)
    {
        $this->name = $name;
    }

    public function getName(): string
    {
        return $this->name;
    }

    /**
     * 
     *
     * @return Address|null
     */

    public function address(): ?Address
    {
        return $this->address;
    }

    
    /**
     * 
     *
     * @param string $newName
     * @param bool $notify
     * @return self
     */
    public function rename(string $newName, bool $notify = false): self
    {
        $this->name = $newName;
        return $this;
    }
}